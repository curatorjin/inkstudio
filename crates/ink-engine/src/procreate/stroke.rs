//! A whole Procreate stroke on the CPU, with the same outside as `cpu::stroke::CpuStroke`.

use super::dab::{Dab, Live, Pen, Planner, Tune};
use super::image::Gray;
use super::paint::{Painter, Pictures, Px};
use super::spec::ProcreateBrushSpec;
use crate::brush::NativeBrushConfig;
use crate::cpu::stroke::CpuStrokeTarget;
use crate::krita::composite::Op;
use crate::krita::info::PenPoint;
use crate::krita::smudge::LayerReader;
use crate::krita::stroke::decode_tile;
use crate::memory::ScratchBackend;
use crate::selection::SparseSelectionMask;
use crate::stroke::rulers::SymmetryBranch;
use crate::tiles::{TileCoord, TileData, TILE_SIZE};
use parking_lot::Mutex;
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};

const TS: i32 = TILE_SIZE as i32;
const TPX: usize = TILE_SIZE as usize * TILE_SIZE as usize;
/// The engine counts speed against 30 pixels per millisecond, faster than a hand moves.
const SPEED: f64 = 6.0;
/// Stamps kept before they go onto the tiles.
const BATCH: usize = 1024;

/// Paint of one brush on one tile.
struct Tile {
    a: Vec<Px>,
    rgb: Option<Vec<[f32; 3]>>,
}

impl Tile {
    fn new(colorful: bool) -> Self {
        Self { a: vec![[0.0; 2]; TPX], rgb: colorful.then(|| vec![[0.0; 3]; TPX]) }
    }
}

/// One brush of the pair.
struct Side {
    spec: ProcreateBrushSpec,
    pics: Pictures,
    live: Live,
    dev: HashMap<TileCoord, Tile>,
}

struct Hand {
    main: Planner,
    dual: Option<Planner>,
    branch: Option<SymmetryBranch>,
    /// Color and amount of the paint picked up from the canvas.
    held: [f32; 4],
}

pub struct ProcreateStroke {
    pub target: CpuStrokeTarget,
    main: Side,
    dual: Option<Side>,
    dual_mode: String,
    tune: Tune,
    branches: Vec<SymmetryBranch>,
    seed: u64,
    hands: Vec<Hand>,
    op: Op,
    burnt_op: Op,
    opacity: f32,
    touched: HashSet<TileCoord>,
    pending: HashSet<TileCoord>,
    base: HashMap<TileCoord, Option<Arc<Vec<u8>>>>,
    selection: Option<SparseSelectionMask>,
    sel_cache: HashMap<TileCoord, Option<Arc<Vec<u8>>>>,
    mask_default: u8,
    alpha_locked: bool,
    mono: bool,
    doc_w: i32,
    doc_h: i32,
    last: Option<PenPoint>,
    bounds: Option<(f32, f32, f32, f32)>,
    pub dab_count: u64,
}

/// Tips and grains ready to paint with, shared by all strokes.
fn picture(hash: &str, inverted: bool) -> Option<Arc<Gray>> {
    type Cache = Mutex<Vec<((String, bool), Arc<Gray>)>>;
    static READY: OnceLock<Cache> = OnceLock::new();
    let ready = READY.get_or_init(Mutex::default);
    let key = (hash.to_string(), inverted);
    {
        let mut r = ready.lock();
        if let Some(i) = r.iter().position(|(k, _)| *k == key) {
            let hit = r.remove(i);
            let img = Arc::clone(&hit.1);
            r.push(hit);
            return Some(img);
        }
    }
    let src = crate::krita::resources::image(hash)?;
    let img = Arc::new(Gray::from_rgba(src.w, src.h, src.px.iter().copied(), inverted));
    let mut r = ready.lock();
    if r.len() >= 24 {
        r.remove(0);
    }
    r.push((key, Arc::clone(&img)));
    Some(img)
}

fn round_tip(softness: f32) -> Arc<Gray> {
    static TIPS: OnceLock<Mutex<HashMap<u32, Arc<Gray>>>> = OnceLock::new();
    let key = (softness * 100.0).round().clamp(0.0, 100.0) as u32;
    let mut tips = TIPS.get_or_init(Mutex::default).lock();
    Arc::clone(tips.entry(key).or_insert_with(|| Arc::new(Gray::round(key as f32 / 100.0))))
}

impl Side {
    /// `None` while a picture is missing.
    fn new(spec: ProcreateBrushSpec, live: Live) -> Option<Self> {
        let shape = if spec.shape.image.is_empty() {
            round_tip(spec.shape.softness)
        } else {
            picture(&spec.shape.image, spec.shape.inverted)?
        };
        let grain = match &spec.grain {
            Some(g) if !g.image.is_empty() => Some(picture(&g.image, g.inverted)?),
            _ => None,
        };
        Some(Self { spec, pics: Pictures { shape, grain }, live, dev: HashMap::new() })
    }

    fn painter<'a>(&'a self, tune: &'a Tune, doc_h: i32) -> Painter<'a> {
        Painter { spec: &self.spec, pics: &self.pics, tune, doc_h: doc_h as f32 }
    }

    /// Puts stamps onto the tiles; returns the tiles they reached.
    fn flush(&mut self, dabs: &[Dab], tune: &Tune, doc_w: i32, doc_h: i32) -> Vec<TileCoord> {
        let mut lists: HashMap<TileCoord, Vec<u32>> = HashMap::new();
        for (i, d) in dabs.iter().enumerate() {
            let (x0, y0, x1, y1) = Painter::bounds(d);
            let (x0, y0) = ((x0.floor() as i32).max(0), (y0.floor() as i32).max(0));
            let (x1, y1) = ((x1.ceil() as i32).min(doc_w), (y1.ceil() as i32).min(doc_h));
            if x1 <= x0 || y1 <= y0 {
                continue;
            }
            for ty in y0 / TS..=(y1 - 1) / TS {
                for tx in x0 / TS..=(x1 - 1) / TS {
                    lists.entry(TileCoord::new(tx, ty)).or_default().push(i as u32);
                }
            }
        }
        let colorful = self.spec.is_colorful();
        let work: Vec<_> = lists
            .into_iter()
            .map(|(c, list)| (c, self.dev.remove(&c).unwrap_or_else(|| Tile::new(colorful)), list))
            .collect();
        let painter = self.painter(tune, doc_h);
        let done: Vec<_> = work
            .into_par_iter()
            .map(|(c, mut t, list)| {
                for i in list {
                    painter.stamp(&dabs[i as usize], c.tx * TS, c.ty * TS, TS, &mut t.a, t.rgb.as_deref_mut());
                }
                (c, t)
            })
            .collect();
        let coords = done.iter().map(|d| d.0).collect();
        self.dev.extend(done);
        coords
    }
}

/// Procreate's name of a blend mode, as `procreateParser.ts` writes it.
fn blend_op(name: &str) -> Op {
    let id = match name {
        "linearBurn" => "linear_burn",
        "colorBurn" => "burn",
        "colorDodge" => "dodge",
        "hardLight" => "hard_light",
        "softLight" => "soft_light",
        "vividLight" => "vivid_light",
        "linearLight" => "linear light",
        "pinLight" => "pin_light",
        "hardMix" => "hard_mix_photoshop",
        "difference" => "diff",
        "luminosity" => "light",
        "lighterColor" => "lighter color",
        "darkerColor" => "darker color",
        other => other,
    };
    Op::parse(id).unwrap_or(Op::Over)
}

/// Direction and steepness of the pen: 1 stands upright, 0 lies.
fn pen(p: &PenPoint) -> Pen {
    let (tx, ty) = (p.x_tilt.to_radians().tan(), p.y_tilt.to_radians().tan());
    let lean = tx.hypot(ty).atan();
    Pen {
        x: p.x,
        y: p.y,
        pressure: p.pressure as f32,
        altitude: (1.0 - lean / std::f64::consts::FRAC_PI_2) as f32,
        azimuth: (lean > 0.02).then(|| ty.atan2(tx) as f32),
        roll: p.rotation.to_radians() as f32,
        speed: (p.speed * SPEED).clamp(0.0, 1.0) as f32,
        grow: p.grow as f32,
        fade: p.fade as f32,
    }
}

fn length(points: &[PenPoint]) -> f32 {
    points.windows(2).map(|w| (w[1].x - w[0].x).hypot(w[1].y - w[0].y)).sum::<f64>() as f32
}

impl ProcreateStroke {
    /// `None` when the brush has no Procreate settings or its images are not uploaded yet.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        brush: &NativeBrushConfig,
        target: CpuStrokeTarget,
        mono_layer: bool,
        alpha_locked: bool,
        selection: Option<SparseSelectionMask>,
        mask_default: u8,
        doc_w: u32,
        doc_h: u32,
        branches: &[SymmetryBranch],
        seed: u64,
    ) -> Option<Self> {
        let mut spec = (**brush.procreate.as_ref()?).clone();
        if !brush.use_pressure {
            spec.ignore_pressure();
        }
        if spec.shape.image.is_empty() {
            // The hardness slider moves the edge of a round tip.
            spec.shape.softness = 1.0 - brush.hardness.clamp(0.0, 1.0);
        }
        let eraser = target == CpuStrokeTarget::Raster && brush.is_effective_eraser();
        if target != CpuStrokeTarget::Raster || eraser {
            // A mask is gray and an eraser has no color: only the amount of paint counts.
            spec.wet = Default::default();
            spec.color = Default::default();
            spec.burnt_edges = 0.0;
            spec.blend_mode = "normal".into();
        }
        let live = Live {
            size: brush.size.max(0.3),
            flow: brush.flow.clamp(0.0, 1.0),
            spacing: brush.spacing.max(0.0),
            angle: brush.custom_tip_angle.to_radians(),
            roundness: brush.thickness.clamp(0.01, 1.0),
            fg: brush.fg_color,
            bg: brush.bg_color,
        };
        let dual = spec.dual.take();
        let op = if eraser { Op::parse("erase")? } else { blend_op(&spec.blend_mode) };
        let burnt_op = blend_op(&spec.burnt_mode);
        let mut dual_mode = String::new();
        let dual = match dual {
            Some(d) => {
                dual_mode = d.mode.clone();
                let live = Live {
                    size: (live.size * d.size).max(0.3),
                    flow: d.flow,
                    spacing: d.spacing,
                    angle: d.angle,
                    roundness: d.roundness.clamp(0.01, 1.0),
                    fg: [1.0; 3],
                    bg: [1.0; 3],
                };
                let mut spec = d.brush;
                spec.dual = None;
                spec.wet = Default::default();
                spec.color = Default::default();
                if !brush.use_pressure {
                    spec.ignore_pressure();
                }
                Some(Side::new(spec, live)?)
            }
            None => None,
        };
        let mut stroke = Self {
            target,
            main: Side::new(spec, live)?,
            dual,
            dual_mode,
            tune: Tune::default(),
            branches: branches.to_vec(),
            seed,
            hands: Vec::new(),
            op,
            burnt_op,
            opacity: brush.opacity.clamp(0.0, 1.0),
            touched: HashSet::new(),
            pending: HashSet::new(),
            base: HashMap::new(),
            selection: selection.filter(|s| !s.is_empty()),
            sel_cache: HashMap::new(),
            mask_default,
            alpha_locked,
            mono: mono_layer && target == CpuStrokeTarget::Raster,
            doc_w: doc_w as i32,
            doc_h: doc_h as i32,
            last: None,
            bounds: None,
            dab_count: 0,
        };
        stroke.hands = stroke.make_hands();
        Some(stroke)
    }

    fn make_hands(&self) -> Vec<Hand> {
        std::iter::once(None)
            .chain(self.branches.iter().copied().map(Some))
            .enumerate()
            .map(|(i, branch)| {
                let seed = self.seed.wrapping_add(i as u64 * 0x9E37);
                let plan = |s: &Side, seed| Planner::new(&s.spec, s.live, self.tune.clone(), seed);
                Hand {
                    main: plan(&self.main, seed),
                    dual: self.dual.as_ref().map(|d| plan(d, seed ^ 0xD0A1)),
                    branch,
                    held: [0.0; 4],
                }
            })
            .collect()
    }

    /// Tells how long the finished stroke is, for the taper at its end.
    pub fn set_length(&mut self, points: &[PenPoint]) {
        let l = length(points);
        for h in &mut self.hands {
            h.main.length = Some(l);
            if let Some(d) = &mut h.dual {
                d.length = Some(l);
            }
        }
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    pub fn discard_pending(&mut self) {
        self.pending.clear();
    }

    pub fn take_bounds(&mut self) -> Option<(f32, f32, f32, f32)> {
        self.bounds.take()
    }

    /// Forgets all paint; everything touched is redrawn by the next live update.
    pub fn reset_accumulation(&mut self) {
        self.main.dev.clear();
        if let Some(d) = &mut self.dual {
            d.dev.clear();
        }
        self.pending.extend(self.touched.iter().copied());
        self.hands = self.make_hands();
        self.last = None;
    }

    /// Moves the pen along `points`. `layer` reads tiles as they were before the stroke.
    /// Returns tiles touched for the first time.
    pub fn stamp(&mut self, points: &[PenPoint], layer: LayerReader) -> Vec<TileCoord> {
        self.run(points, false, layer)
    }

    /// Pen up: a tap that never moved still leaves a stamp.
    pub fn finish(&mut self, layer: LayerReader) -> Vec<TileCoord> {
        self.run(&[], true, layer)
    }

    fn run(&mut self, points: &[PenPoint], finish: bool, layer: LayerReader) -> Vec<TileCoord> {
        let old = self.touched.clone();
        let mut hands = std::mem::take(&mut self.hands);
        for h in &mut hands {
            let (mut dabs, mut second) = (Vec::new(), Vec::new());
            for p in points {
                let p = match &h.branch {
                    Some(t) => {
                        let (x, y) = t.transform_point(p.x, p.y);
                        let (x_tilt, y_tilt) = t.transform_vec(p.x_tilt, p.y_tilt);
                        PenPoint { x, y, x_tilt, y_tilt, ..*p }
                    }
                    None => *p,
                };
                let p = pen(&p);
                h.main.move_to(&p, &mut dabs);
                if let Some(d) = &mut h.dual {
                    d.move_to(&p, &mut second);
                }
                if dabs.len() + second.len() > BATCH {
                    self.flush(&mut dabs, &mut second, &mut h.held, layer);
                }
            }
            if finish {
                h.main.finish(&mut dabs);
                if let Some(d) = &mut h.dual {
                    d.finish(&mut second);
                }
            }
            self.flush(&mut dabs, &mut second, &mut h.held, layer);
        }
        self.hands = hands;
        self.last = points.last().copied().or(self.last);
        self.touched.difference(&old).copied().collect()
    }

    fn flush(&mut self, dabs: &mut Vec<Dab>, second: &mut Vec<Dab>, held: &mut [f32; 4], layer: LayerReader) {
        self.dab_count += dabs.len() as u64;
        for d in dabs.iter() {
            let b = Painter::bounds(d);
            self.bounds = Some(match self.bounds {
                Some(p) => (p.0.min(b.0), p.1.min(b.1), p.2.max(b.2), p.3.max(b.3)),
                None => b,
            });
        }
        let (w, h) = (self.doc_w, self.doc_h);
        let mut reached = Vec::new();
        if self.main.spec.is_wet() {
            // Every stamp picks up what the ones before it left.
            let mut seen: HashMap<TileCoord, Option<Vec<u8>>> = HashMap::new();
            for mut d in dabs.drain(..) {
                self.wet(&mut d, held, &mut seen, layer);
                reached.extend(self.main.flush(std::slice::from_ref(&d), &self.tune, w, h));
            }
        } else if !dabs.is_empty() {
            reached = self.main.flush(dabs, &self.tune, w, h);
            dabs.clear();
        }
        if let Some(side) = self.dual.as_mut().filter(|_| !second.is_empty()) {
            reached.extend(side.flush(second, &self.tune, w, h));
            second.clear();
        }
        self.touched.extend(reached.iter().copied());
        self.pending.extend(reached);
    }

    /// Mixes the paint of a stamp with what lies under it.
    fn wet(&self, d: &mut Dab, held: &mut [f32; 4], seen: &mut HashMap<TileCoord, Option<Vec<u8>>>, layer: LayerReader) {
        let w = &self.main.spec.wet;
        let mut sum = [0.0f32; 4];
        for k in 0..25 {
            let at = |n: i32| (n as f32 - 2.0) * d.size * 0.16;
            let (x, y) = ((d.x + at(k % 5)).floor() as i32, (d.y + at(k / 5)).floor() as i32);
            if x < 0 || y < 0 || x >= self.doc_w || y >= self.doc_h {
                continue;
            }
            let c = TileCoord::new(x / TS, y / TS);
            let i = ((y % TS) * TS + x % TS) as usize;
            let under = seen.entry(c).or_insert_with(|| layer(c));
            let mut px = under.as_ref().map_or([0.0; 4], |t| {
                let a = f32::from(t[i * 4 + 3]) / 255.0;
                let v = |k: usize| f32::from(t[i * 4 + k]) / 255.0 * a;
                [v(0), v(1), v(2), a]
            });
            if let Some(Tile { a, rgb: Some(rgb) }) = self.main.dev.get(&c) {
                let a = a[i][0] * self.opacity;
                for (k, v) in px.iter_mut().enumerate() {
                    *v = *v * (1.0 - a) + if k < 3 { rgb[i][k] * a } else { a };
                }
            }
            for (s, v) in sum.iter_mut().zip(px) {
                *s += v / 25.0;
            }
        }
        // Pull: how long the brush carries what it has picked up.
        let carry = (w.pull * 0.9).clamp(0.0, 0.98);
        for (h, s) in held.iter_mut().zip(sum) {
            *h = *h * carry + s * (1.0 - carry);
        }
        // Charge: a brush with less paint on it runs dry sooner, attack makes it give paint harder.
        let left = if w.charge >= 1.0 {
            1.0
        } else {
            (-d.way / (self.main.live.size * (1.0 + 60.0 * w.charge.max(0.0)))).exp()
        };
        let own = ((1.0 - d.wetness) * left * (0.5 + w.attack)).clamp(0.0, 1.0);
        let picked = held[3] * (1.0 - own);
        if picked + own > 1e-4 {
            let from: [f32; 3] = std::array::from_fn(|k| if held[3] > 1e-4 { held[k] / held[3] } else { d.color[k] });
            let t = picked / (picked + own);
            d.color = std::array::from_fn(|k| d.color[k] + (from[k] - d.color[k]) * t);
        }
        d.cap *= (picked + own).clamp(0.0, 1.0);
    }

    /// Remembers the pre-stroke pixels of a newly touched tile.
    pub fn set_base_tile(&mut self, c: TileCoord, before: Option<&Arc<TileData>>, scratch: Option<&dyn ScratchBackend>) {
        if self.base.contains_key(&c) || self.target == CpuStrokeTarget::Selection {
            return;
        }
        let px = decode_tile(self.target, self.mask_default, before, scratch);
        self.base.insert(c, px.map(Arc::new));
    }

    /// The same from plain straight RGBA8 pixels.
    pub fn set_base_rgba(&mut self, c: TileCoord, px: Option<Vec<u8>>) {
        self.base.entry(c).or_insert_with(|| px.map(Arc::new));
    }

    fn selection_tile(&mut self, c: TileCoord) -> Option<Arc<Vec<u8>>> {
        let sel = self.selection.as_ref()?;
        self.sel_cache
            .entry(c)
            .or_insert_with(|| {
                let t = sel.materialize_tile(c);
                (t.len() == TPX).then(|| Arc::new(t))
            })
            .clone()
    }

    pub fn take_live_tiles(&mut self) -> Vec<(TileCoord, Vec<u8>)> {
        let coords: Vec<TileCoord> = self.pending.drain().collect();
        self.commit(&coords)
    }

    pub fn commit_all_tiles(&mut self) -> Vec<(TileCoord, Vec<u8>)> {
        self.pending.clear();
        let coords: Vec<TileCoord> = self.touched.iter().copied().collect();
        self.commit(&coords)
    }

    /// Alpha of the finished stroke on one tile.
    fn alpha(&self, c: TileCoord) -> Vec<f32> {
        let main = self.main.painter(&self.tune, self.doc_h);
        let first = self.main.dev.get(&c);
        let second = self.dual.as_ref().map(|s| (s.painter(&self.tune, self.doc_h), s.dev.get(&c)));
        (0..TPX)
            .map(|i| {
                let (x, y) = (c.tx * TS + i as i32 % TS, c.ty * TS + i as i32 / TS);
                let mut a = first.map_or(0.0, |t| main.finish(t.a[i][0], x, y));
                if let Some((p, t)) = &second {
                    let b = t.map_or(0.0, |t| p.finish(t.a[i][0], x, y));
                    if a + b > 0.0 {
                        a = Painter::join(&self.dual_mode, a, b);
                    }
                }
                main.threshold(a)
            })
            .collect()
    }

    fn commit(&mut self, coords: &[TileCoord]) -> Vec<(TileCoord, Vec<u8>)> {
        let jobs: Vec<_> = coords
            .iter()
            .map(|&c| (c, self.base.get(&c).cloned().flatten(), self.selection_tile(c)))
            .collect();
        let this = &*self;
        let is_mask = this.target == CpuStrokeTarget::Mask;
        let burnt = this.main.spec.burnt_edges;
        jobs.into_par_iter()
            .map(|(c, base, sel)| {
                let mut out = base.as_deref().cloned().unwrap_or_else(|| vec![0; TPX * 4]);
                let alpha = this.alpha(c);
                let rgb = this.main.dev.get(&c).and_then(|t| t.rgb.as_ref());
                let byte = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
                for (i, px) in out.chunks_exact_mut(4).enumerate() {
                    let a = alpha[i];
                    if a <= 0.0 {
                        continue;
                    }
                    let [r, g, b] = rgb.map_or(this.main.live.fg, |t| t[i]).map(byte);
                    let m = sel.as_ref().map_or(255, |v| v[i]);
                    let mut d = [px[0], px[1], px[2], px[3]];
                    this.op.apply([r, g, b, byte(a)], &mut d, m, this.opacity, this.alpha_locked);
                    if burnt > 0.0 {
                        let edge = 4.0 * a * (1.0 - a) * burnt;
                        this.burnt_op.apply([r, g, b, byte(edge)], &mut d, m, this.opacity, true);
                    }
                    px.copy_from_slice(&d);
                }
                if this.mono {
                    for px in out.chunks_exact_mut(4) {
                        px[3] = if px[3] >= 128 { 255 } else { 0 };
                    }
                }
                if is_mask {
                    for px in out.chunks_exact_mut(4) {
                        let l = 0.299 * f32::from(px[0]) + 0.587 * f32::from(px[1]) + 0.114 * f32::from(px[2]);
                        if px[0] != px[1] || px[1] != px[2] {
                            px[..3].fill(l.round() as u8);
                        }
                    }
                }
                (c, out)
            })
            .collect()
    }

    /// Stroke alpha of a selection stroke.
    pub fn selection_alpha_tiles(&self) -> Vec<(TileCoord, Vec<u8>)> {
        let byte = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
        self.touched.iter().map(|&c| (c, self.alpha(c).into_iter().map(byte).collect())).collect()
    }

    /// Decodes a tile for `stamp`'s layer reader.
    pub fn decode(&self) -> (CpuStrokeTarget, u8) {
        (self.target, self.mask_default)
    }
}
