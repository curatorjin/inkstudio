//! A whole Krita stroke on the CPU, with the same outside as `cpu::stroke::CpuStroke`.

use super::composite::{alpha_darken, alpha_darken_gray, mul, MaskOp, Op, Px};
use super::dab::{BrushOp, LiveSettings, PlacedDab, StrokeRandom};
use super::info::{PenPoint, Spacing};
use super::smudge::{LayerReader, Smudge};
use super::spec::KritaBrushSpec;
use crate::brush::NativeBrushConfig;
use crate::cpu::stroke::CpuStrokeTarget;
use crate::memory::ScratchBackend;
use crate::selection::SparseSelectionMask;
use crate::stroke::rulers::SymmetryBranch;
use crate::stroke::spline::CubicBezierSegment;
use crate::stroke::StrokePoint;
use crate::tiles::{TileCoord, TileData, TILE_SIZE};
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

const TS: i32 = TILE_SIZE as i32;
/// Krita's tile side.
const CELL: i32 = 64;
const TPX: usize = TILE_SIZE as usize * TILE_SIZE as usize;

/// Krita's fastest pen, in pixels per millisecond.
const FULL_SPEED: f64 = 30.0;

/// The brush (and masking brush) of one symmetry branch.
struct Hand {
    main: BrushOp,
    masking: Option<BrushOp>,
    branch: Option<SymmetryBranch>,
    smudge: Option<usize>,
}

pub struct KritaStroke {
    pub target: CpuStrokeTarget,
    spec: KritaBrushSpec,
    live: LiveSettings,
    branches: Vec<SymmetryBranch>,
    seed: u64,
    start: Option<(f64, f64)>,
    hands: Vec<Hand>,
    smudge: Option<Smudge>,
    /// Dabs go straight onto the layer ("build up").
    direct: bool,
    op: Op,
    mask_op: MaskOp,
    dev: HashMap<TileCoord, Vec<Px>>,
    mask_dev: HashMap<TileCoord, Vec<[u8; 2]>>,
    touched: HashSet<TileCoord>,
    /// Squares of `CELL` pixels a dab reached, for the ops that also change what lies around the paint.
    cells: HashSet<(i32, i32)>,
    pending: HashSet<TileCoord>,
    base: HashMap<TileCoord, Option<Arc<Vec<u8>>>>,
    selection: Option<SparseSelectionMask>,
    sel_cache: HashMap<TileCoord, Option<Arc<Vec<u8>>>>,
    mask_default: u8,
    selection_erase: bool,
    alpha_locked: bool,
    mono: bool,
    doc_w: i32,
    doc_h: i32,
    last: Option<PenPoint>,
    painted: bool,
    /// Bounds of the dabs since `take_bounds`.
    bounds: Option<(f32, f32, f32, f32)>,
    pub dab_count: u64,
}

fn channel(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0).round() as u8
}

/// Pen point of the engine in Krita's units.
pub fn pen_point(p: &StrokePoint, start_ms: f64) -> PenPoint {
    PenPoint {
        x: p.x,
        y: p.y,
        pressure: f64::from(p.pressure).clamp(0.0, 1.0),
        x_tilt: f64::from(p.tilt_x).clamp(-60.0, 60.0),
        y_tilt: f64::from(p.tilt_y).clamp(-60.0, 60.0),
        rotation: f64::from(p.twist),
        tangential: 0.0,
        time: (p.timestamp_ms - start_ms).max(0.0),
        speed: (p.velocity / FULL_SPEED).clamp(0.0, 1.0),
        grow: 0.0,
        fade: 0.0,
    }
}

/// Gives the pen the edited thickness and opacity of a vector line.
pub fn shape_line(brush: &NativeBrushConfig, pen: &mut [PenPoint]) {
    let Some(line) = brush.line_profile.as_deref() else { return };
    let mut dist = 0.0;
    let mut last: Option<(f64, f64)> = None;
    for p in pen {
        if let Some((x, y)) = last {
            dist += (p.x - x).hypot(p.y - y);
        }
        last = Some((p.x, p.y));
        let (size, opacity) = line.at(dist);
        p.grow = f64::from(size) - 1.0;
        p.fade = 1.0 - f64::from(opacity);
    }
}

/// Straight pieces of a curve, fine enough that no dab moves by more than half a pixel.
pub fn flatten(seg: &CubicBezierSegment, start_ms: f64, out: &mut Vec<PenPoint>) {
    let (a, b) = (pen_point(&seg.p0, start_ms), pen_point(&seg.p3, start_ms));
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let len = dx.hypot(dy);
    let off = |x: f64, y: f64| {
        if len < 1e-9 { (x - a.x).hypot(y - a.y) } else { ((x - a.x) * dy - (y - a.y) * dx).abs() / len }
    };
    let bend = off(seg.cp1x, seg.cp1y).max(off(seg.cp2x, seg.cp2y));
    let n = if bend < 0.5 { 1 } else { ((bend / 0.5).sqrt().ceil() as usize).clamp(2, 64) };
    for i in 1..=n {
        let t = i as f64 / n as f64;
        let mut p = a.mix(&b, t);
        if i < n {
            let (x, y, _, _) = seg.eval_pos_tangent(t);
            (p.x, p.y) = (x, y);
        }
        out.push(p);
    }
}

impl KritaStroke {
    /// `None` when the brush has no Krita settings or its images are not uploaded yet.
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
        let mut spec = (**brush.krita.as_ref()?).clone();
        if target == CpuStrokeTarget::Selection {
            spec.smudge = None;
            spec.build_up = false;
            spec.composite_op = "normal".into();
        }
        let eraser = target == CpuStrokeTarget::Raster && brush.is_effective_eraser();
        if eraser {
            spec.composite_op = "erase".into();
        }
        // The hardness slider moves both fades of a generated tip.
        let soft = (spec.tip.hfade + spec.tip.vfade) / 2.0;
        let hardness = decimal(brush.hardness).clamp(0.0, 1.0);
        if spec.tip.auto && (soft - hardness).abs() > 1e-4 {
            let k = if soft > 1e-6 { hardness / soft } else { 0.0 };
            for fade in [&mut spec.tip.hfade, &mut spec.tip.vfade] {
                *fade = if soft > 1e-6 { (*fade * k).min(1.0) } else { hardness };
            }
        }
        // A mask has no transparency to erase: the eraser arrives as black paint.
        if target == CpuStrokeTarget::Mask && spec.composite_op == "erase" {
            spec.composite_op = "normal".into();
        }
        spec.follow_pressure_switch(brush.use_pressure);
        let op = Op::parse(&spec.composite_op).unwrap_or(Op::Over);
        let live = LiveSettings {
            size: decimal(brush.size),
            opacity: decimal(brush.opacity).clamp(0.0, 1.0),
            flow: decimal(brush.flow).clamp(0.0, 1.0),
            spacing: decimal(brush.spacing),
            angle: -decimal(brush.custom_tip_angle).to_radians(),
            ratio: decimal(brush.thickness),
            fg: brush.fg_color.map(channel),
            bg: brush.bg_color.map(channel),
        };
        let mask_op = spec
            .masking
            .as_ref()
            .and_then(|m| MaskOp::parse(&m.composite_op))
            .unwrap_or(MaskOp::Multiply);
        let smudge = spec.smudge.as_ref().map(|_| Smudge::new(&spec, op, doc_w, doc_h));
        let direct = spec.build_up && spec.masking.is_none() && smudge.is_none();
        let mut stroke = Self {
            target,
            spec,
            live,
            branches: branches.to_vec(),
            seed,
            start: None,
            hands: Vec::new(),
            smudge,
            direct,
            op,
            mask_op,
            dev: HashMap::new(),
            mask_dev: HashMap::new(),
            touched: HashSet::new(),
            cells: HashSet::new(),
            pending: HashSet::new(),
            base: HashMap::new(),
            selection: selection.filter(|s| !s.is_empty()),
            sel_cache: HashMap::new(),
            mask_default,
            selection_erase: false,
            alpha_locked,
            mono: mono_layer && target == CpuStrokeTarget::Raster,
            doc_w: doc_w as i32,
            doc_h: doc_h as i32,
            last: None,
            painted: false,
            bounds: None,
            dab_count: 0,
        };
        stroke.hands = stroke.make_hands()?;
        Some(stroke)
    }

    /// Whether the brush picks up all layers and needs `set_picture`.
    pub fn wants_picture(&self) -> bool {
        self.target == CpuStrokeTarget::Raster && self.spec.smudge.as_ref().is_some_and(|s| s.merged)
    }

    pub fn set_picture(&mut self, picture: super::smudge::Picture) {
        if let Some(s) = &mut self.smudge {
            s.set_picture(picture);
        }
    }

    fn make_hands(&self) -> Option<Vec<Hand>> {
        std::iter::once(None)
            .chain(self.branches.iter().copied().map(Some))
            .enumerate()
            .map(|(i, branch)| {
                let random = StrokeRandom::new(self.seed.wrapping_add(i as u64 * 0x9E37));
                // Opacity strength of a wash stroke applies once, when the stroke lands.
                let main = BrushOp::new(&self.spec, self.live, self.direct || self.smudge.is_some(), random.clone())?;
                let masking = match self.spec.masking.as_ref().filter(|_| self.smudge.is_none()) {
                    Some(m) => {
                        let t = &m.brush.tip;
                        let live = LiveSettings {
                            size: self.live.size * m.size_coeff,
                            opacity: m.opacity,
                            flow: m.flow,
                            spacing: t.spacing,
                            angle: t.angle,
                            ratio: t.ratio,
                            fg: [255; 3],
                            bg: [0; 3],
                        };
                        Some(BrushOp::new(&m.brush, live, true, random)?)
                    }
                    None => None,
                };
                Some(Hand { main, masking, branch, smudge: self.smudge.is_some().then_some(i) })
            })
            .collect()
    }

    pub fn is_airbrush(&self) -> bool {
        self.spec.airbrush_rate > 0.0
    }

    pub fn set_selection_erase(&mut self, erase: bool) {
        self.selection_erase = erase;
    }

    pub fn is_selection_erase(&self) -> bool {
        self.target == CpuStrokeTarget::Selection && self.selection_erase
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    pub fn discard_pending(&mut self) {
        self.pending.clear();
    }

    pub fn touched_coords(&self) -> Vec<TileCoord> {
        self.touched.iter().copied().collect()
    }

    /// Document area painted since the last call.
    pub fn take_bounds(&mut self) -> Option<(f32, f32, f32, f32)> {
        self.bounds.take()
    }

    /// Forgets all paint; everything touched is redrawn by the next live update.
    pub fn reset_accumulation(&mut self) {
        self.dev.clear();
        self.mask_dev.clear();
        self.cells.clear();
        if let Some(s) = &mut self.smudge {
            s.reset();
        }
        self.pending.extend(self.touched.iter().copied());
        if let Some(h) = self.make_hands() {
            self.hands = h;
        }
        self.last = None;
        self.start = None;
        self.painted = false;
    }

    /// Where the pen counts as coming from for the first dab's direction (Krita's scripted
    /// strokes come from the document corner, real ones from their first point).
    pub fn set_start(&mut self, at: (f64, f64)) {
        self.start = Some(at);
    }

    /// Moves the pen along `points`. `layer` reads tiles as they were before the stroke.
    /// Returns tiles touched for the first time.
    pub fn stamp(&mut self, points: &[PenPoint], layer: LayerReader) -> Vec<TileCoord> {
        let mut jobs: Vec<PlacedDab> = Vec::new();
        let mut mask_jobs: Vec<PlacedDab> = Vec::new();
        let before = self.touched.len();
        let old: HashSet<TileCoord> = self.touched.clone();
        for p in points {
            let Some(from) = self.last.replace(*p) else {
                let at = self.start.unwrap_or((p.x, p.y));
                for h in &mut self.hands {
                    let at = h.branch.map_or(at, |b| b.transform_point(at.0, at.1));
                    h.main.start_at(at);
                    if let Some(m) = &mut h.masking {
                        m.start_at(at);
                    }
                }
                continue;
            };
            self.line(&from, p, layer, &mut jobs, &mut mask_jobs, false);
        }
        self.flush(jobs, mask_jobs, layer);
        if self.touched.len() == before {
            return Vec::new();
        }
        self.touched.difference(&old).copied().collect()
    }

    /// Pen up: a tap that never moved still leaves one dab.
    pub fn finish(&mut self, layer: LayerReader) -> Vec<TileCoord> {
        let Some(p) = self.last.filter(|_| !self.painted) else { return Vec::new() };
        let old = self.touched.clone();
        let (mut jobs, mut mask_jobs) = (Vec::new(), Vec::new());
        self.line(&p, &p, layer, &mut jobs, &mut mask_jobs, true);
        self.flush(jobs, mask_jobs, layer);
        self.touched.difference(&old).copied().collect()
    }

    fn line(
        &mut self,
        a: &PenPoint,
        b: &PenPoint,
        layer: LayerReader,
        jobs: &mut Vec<PlacedDab>,
        mask_jobs: &mut Vec<PlacedDab>,
        tap: bool,
    ) {
        let mut hands = std::mem::take(&mut self.hands);
        for h in &mut hands {
            let through = |p: &PenPoint| match &h.branch {
                Some(t) => {
                    let (x, y) = t.transform_point(p.x, p.y);
                    let (tx, ty) = t.transform_vec(p.x_tilt, p.y_tilt);
                    PenPoint { x, y, x_tilt: tx, y_tilt: ty, ..*p }
                }
                None => *p,
            };
            let (a, b) = (through(a), through(b));
            let raw = self.smudge.as_ref().is_some_and(|s| s.lightness);
            let is_smudge = h.smudge.is_some();
            let mut paint_main = |op: &mut BrushOp, p: &PenPoint, angle: Option<f64>| -> Spacing {
                self.painted = true;
                self.dab_count += 1;
                if is_smudge {
                    let (made, spacing) = op.smudge_at(p, angle, raw);
                    if let Some((dab, rates)) = made {
                        self.grow_bounds(&dab);
                        let mut smudge = self.smudge.take().expect("smudge brush");
                        let mut pending = std::mem::take(&mut self.pending);
                        let locked = self.alpha_locked;
                        smudge.paint(&dab, &rates, layer, &mut |c| self.selection_tile(c), locked, &mut pending);
                        self.touched.extend(smudge.touched.iter().copied());
                        self.pending = pending;
                        self.smudge = Some(smudge);
                    }
                    return spacing;
                }
                let (made, spacing) = op.paint_at(p, angle);
                if let Some(dab) = made {
                    self.grow_bounds(&dab);
                    jobs.push(dab);
                }
                spacing
            };
            if tap {
                paint_main(&mut h.main, &a, None);
            } else {
                h.main.line(&a, &b, &mut paint_main);
            }
            for dab in h.main.take_pixels() {
                self.painted = true;
                self.grow_bounds(&dab);
                jobs.push(dab);
            }
            if let Some(m) = &mut h.masking {
                let mut paint = |op: &mut BrushOp, p: &PenPoint, angle: Option<f64>| -> Spacing {
                    let (made, spacing) = op.paint_at(p, angle);
                    mask_jobs.extend(made);
                    spacing
                };
                if tap {
                    paint(m, &a, None);
                } else {
                    m.line(&a, &b, &mut paint);
                }
                mask_jobs.extend(m.take_pixels());
            }
            // Long strokes in one batch would keep every dab in memory.
            if jobs.len() + mask_jobs.len() > 512 {
                let (j, m) = (std::mem::take(jobs), std::mem::take(mask_jobs));
                self.flush(j, m, layer);
            }
        }
        self.hands = hands;
    }

    fn grow_bounds(&mut self, d: &PlacedDab) {
        let b = (d.x as f32, d.y as f32, d.x as f32 + d.dab.w as f32, d.y as f32 + d.dab.h as f32);
        self.bounds = Some(match self.bounds {
            Some(p) => (p.0.min(b.0), p.1.min(b.1), p.2.max(b.2), p.3.max(b.3)),
            None => b,
        });
    }

    fn buckets(&self, jobs: &[PlacedDab]) -> HashMap<TileCoord, Vec<u32>> {
        let mut out: HashMap<TileCoord, Vec<u32>> = HashMap::new();
        for (i, d) in jobs.iter().enumerate() {
            let (x0, y0) = (d.x.max(0), d.y.max(0));
            let (x1, y1) = ((d.x + d.dab.w as i32).min(self.doc_w), (d.y + d.dab.h as i32).min(self.doc_h));
            if x1 <= x0 || y1 <= y0 {
                continue;
            }
            for ty in y0 / TS..=(y1 - 1) / TS {
                for tx in x0 / TS..=(x1 - 1) / TS {
                    out.entry(TileCoord::new(tx, ty)).or_default().push(i as u32);
                }
            }
        }
        out
    }

    /// Puts rendered dabs onto the stroke (or, building up, onto the layer), tile by tile.
    fn flush(&mut self, jobs: Vec<PlacedDab>, mask_jobs: Vec<PlacedDab>, layer: LayerReader) {
        if !self.direct && self.op.changes_surroundings() {
            for d in &jobs {
                let last = |at: i32, len: usize| (at + len as i32 - 1).div_euclid(CELL);
                for y in d.y.div_euclid(CELL)..=last(d.y, d.dab.h) {
                    self.cells.extend((d.x.div_euclid(CELL)..=last(d.x, d.dab.w)).map(|x| (x, y)));
                }
            }
        }
        if !jobs.is_empty() {
            let mut work = Vec::new();
            for (c, list) in self.buckets(&jobs) {
                let tile = self.dev.remove(&c).unwrap_or_else(|| {
                    if self.direct { read_tile(layer, c) } else { vec![[0; 4]; TPX] }
                });
                let sel = if self.direct { self.selection_tile(c) } else { None };
                self.touched.insert(c);
                self.pending.insert(c);
                work.push((c, tile, list, sel));
            }
            let (direct, op, locked) = (self.direct, self.op, self.alpha_locked);
            let build_up = self.spec.build_up;
            let jobs = &jobs;
            let done: Vec<_> = work
                .into_par_iter()
                .map(|(c, mut tile, list, sel)| {
                    for i in list {
                        let d = &jobs[i as usize];
                        rows(d, c, |to, from, n| {
                            let (dst, src) = (&mut tile[to..to + n], &d.dab.px[from..from + n]);
                            if direct {
                                for (k, (p, s)) in dst.iter_mut().zip(src).enumerate() {
                                    let m = sel.as_ref().map_or(255, |v| v[to + k]);
                                    op.apply(*s, p, m, d.opacity, locked);
                                }
                            } else if build_up {
                                for (p, s) in dst.iter_mut().zip(src) {
                                    Op::Over.apply(*s, p, 255, d.opacity, false);
                                }
                            } else {
                                for (p, s) in dst.iter_mut().zip(src) {
                                    alpha_darken(*s, p, d.opacity, d.flow, d.average);
                                }
                            }
                        });
                    }
                    (c, tile)
                })
                .collect();
            self.dev.extend(done);
        }
        if !mask_jobs.is_empty() {
            let mut work = Vec::new();
            for (c, list) in self.buckets(&mask_jobs) {
                let tile = self.mask_dev.remove(&c).unwrap_or_else(|| vec![[0; 2]; TPX]);
                if self.touched.contains(&c) {
                    self.pending.insert(c);
                }
                work.push((c, tile, list));
            }
            let jobs = &mask_jobs;
            let done: Vec<_> = work
                .into_par_iter()
                .map(|(c, mut tile, list)| {
                    for i in list {
                        let d = &jobs[i as usize];
                        rows(d, c, |to, from, n| {
                            for (p, s) in tile[to..to + n].iter_mut().zip(&d.dab.px[from..from + n]) {
                                alpha_darken_gray([s[0], s[3]], p, d.opacity, d.flow, d.average);
                            }
                        });
                    }
                    (c, tile)
                })
                .collect();
            self.mask_dev.extend(done);
        }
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
        let coords = self.touched_coords();
        self.commit(&coords)
    }

    fn commit(&mut self, coords: &[TileCoord]) -> Vec<(TileCoord, Vec<u8>)> {
        let jobs: Vec<_> = coords
            .iter()
            .map(|&c| (c, self.base.get(&c).cloned().flatten(), self.selection_tile(c)))
            .collect();
        let this = &*self;
        // Generators and tips are not `Sync`; only plain pixel maps go to the threads.
        let (dev, mask_dev, smudge) = (&this.dev, &this.mask_dev, this.smudge.as_ref());
        let (cells, around) = (&this.cells, this.op.changes_surroundings());
        let (direct, op, mask_op) = (this.direct, this.op, this.mask_op);
        let masked = this.spec.masking.is_some() && smudge.is_none();
        let is_mask = this.target == CpuStrokeTarget::Mask;
        let (opacity, locked, mono) = (this.live.opacity as f32, this.alpha_locked, this.mono);
        jobs.into_par_iter()
            .map(|(c, base, sel)| {
                let blank = || base.as_deref().cloned().unwrap_or_else(|| vec![0; TPX * 4]);
                let mut out = match smudge {
                    Some(s) if s.touched.contains(&c) => s.tile(c),
                    Some(_) => blank(),
                    None => match dev.get(&c) {
                        None => blank(),
                        Some(t) if direct => t.iter().flatten().copied().collect(),
                        Some(t) => {
                            let mut out = blank();
                            let mask = mask_dev.get(&c);
                            for (i, px) in out.chunks_exact_mut(4).enumerate() {
                                let mut s = t[i];
                                if s[3] == 0 && !masked {
                                    let (x, y) = (c.tx * TS + i as i32 % TS, c.ty * TS + i as i32 / TS);
                                    let free = sel.as_ref().is_none_or(|v| v[i] > 0);
                                    if !(around && free && cells.contains(&(x.div_euclid(CELL), y.div_euclid(CELL)))) {
                                        continue;
                                    }
                                }
                                if masked {
                                    let [g, a] = mask.map_or([0; 2], |m| m[i]);
                                    s[3] = mask_op.apply(mul(u32::from(g), u32::from(a)) as u8, s[3], None);
                                }
                                let mut d = [px[0], px[1], px[2], px[3]];
                                op.apply(s, &mut d, sel.as_ref().map_or(255, |v| v[i]), opacity, locked);
                                px.copy_from_slice(&d);
                            }
                            out
                        }
                    },
                };
                if mono {
                    for px in out.chunks_exact_mut(4) {
                        px[3] = if px[3] >= 128 { 255 } else { 0 };
                    }
                }
                if is_mask {
                    // Colored tips and textures count by their brightness.
                    for px in out.chunks_exact_mut(4) {
                        if px[0] != px[1] || px[1] != px[2] {
                            let l = 0.299 * f32::from(px[0]) + 0.587 * f32::from(px[1]) + 0.114 * f32::from(px[2]);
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
        self.dev.iter().map(|(&c, t)| (c, t.iter().map(|p| p[3]).collect())).collect()
    }

    /// Decodes a tile for `stamp`'s layer reader.
    pub fn decode(&self) -> (CpuStrokeTarget, u8) {
        (self.target, self.mask_default)
    }
}

/// A setting as it was typed: 0.45, not 0.449999988. Krita rounds sizes down, so this can cost a pixel.
fn decimal(v: f32) -> f64 {
    v.to_string().parse().unwrap_or_else(|_| f64::from(v))
}

/// Straight RGBA8 of a stored tile; masks become opaque gray.
pub fn decode_tile(
    target: CpuStrokeTarget,
    mask_default: u8,
    tile: Option<&Arc<TileData>>,
    scratch: Option<&dyn ScratchBackend>,
) -> Option<Vec<u8>> {
    match target {
        CpuStrokeTarget::Selection => None,
        CpuStrokeTarget::Raster => tile.and_then(|t| t.to_rgba8(scratch, false).ok()).filter(|v| v.len() == TPX * 4),
        CpuStrokeTarget::Mask => {
            let raw = match tile {
                Some(t) => match t.solid_rgba8() {
                    Some(p) => vec![p[0]; TPX],
                    None => t.materialize_raw(scratch).unwrap_or_default(),
                },
                None => Vec::new(),
            };
            let raw = if raw.len() == TPX { raw } else { vec![mask_default; TPX] };
            Some(raw.iter().flat_map(|&v| [v, v, v, 255]).collect())
        }
    }
}

fn read_tile(layer: LayerReader, c: TileCoord) -> Vec<Px> {
    match layer(c) {
        Some(px) => px.chunks_exact(4).map(|p| [p[0], p[1], p[2], p[3]]).collect(),
        None => vec![[0; 4]; TPX],
    }
}

/// Row pieces of a dab inside tile `c`: (offset in tile, offset in dab, length).
fn rows(d: &PlacedDab, c: TileCoord, mut f: impl FnMut(usize, usize, usize)) {
    let (ox, oy) = (c.tx * TS, c.ty * TS);
    let (x0, x1) = (d.x.max(ox), (d.x + d.dab.w as i32).min(ox + TS));
    if x1 <= x0 {
        return;
    }
    for y in d.y.max(oy)..(d.y + d.dab.h as i32).min(oy + TS) {
        let to = (y - oy) * TS + x0 - ox;
        let from = (y - d.y) * d.dab.w as i32 + x0 - d.x;
        f(to as usize, from as usize, (x1 - x0) as usize);
    }
}
