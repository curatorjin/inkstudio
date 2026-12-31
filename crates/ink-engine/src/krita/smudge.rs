//! Color smudge engine: every dab picks up the layer and mixes it with the paint color.

use super::brush::{mul255, set_lightness, Dab, APPLY_ALPHA, APPLY_LIGHTNESS};
use super::composite::{to_u8, Op};
use super::dab::{qround, PlacedDab, SmudgeRates};
use super::spec::KritaBrushSpec;
use crate::tiles::{TileCoord, TILE_SIZE};
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

const TS: i32 = TILE_SIZE as i32;

/// Krita paints past the edge of the document and picks that paint up again. A stroke remembers
/// this much of it; the layer itself never gets it.
const OUTSIDE: i32 = 2048;

/// Straight color and alpha, 0..=1.
pub type Fx = [f32; 4];

/// All layers together before the stroke, straight RGBA8 by tile.
pub type Picture = Arc<HashMap<TileCoord, Vec<u8>>>;

/// Reads the layer's pixels before the stroke (straight RGBA8, whole tiles).
pub type LayerReader<'a> = &'a dyn Fn(TileCoord) -> Option<Vec<u8>>;

#[derive(Clone, Copy, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

/// Deep-color copy of the layer the smudge works on.
struct Canvas {
    tiles: HashMap<TileCoord, Vec<Fx>>,
    doc_w: i32,
    doc_h: i32,
}

impl Canvas {
    fn load(&mut self, r: Rect, reader: LayerReader) {
        let (x0, y0) = (r.x.max(-OUTSIDE), r.y.max(-OUTSIDE));
        let (x1, y1) = ((r.x + r.w).min(self.doc_w + OUTSIDE), (r.y + r.h).min(self.doc_h + OUTSIDE));
        if x1 <= x0 || y1 <= y0 {
            return;
        }
        for ty in y0.div_euclid(TS)..=(y1 - 1).div_euclid(TS) {
            for tx in x0.div_euclid(TS)..=(x1 - 1).div_euclid(TS) {
                let c = TileCoord::new(tx, ty);
                let inside = self.inside(c);
                self.tiles.entry(c).or_insert_with(|| match inside.then(|| reader(c)).flatten() {
                    Some(px) => px.chunks_exact(4).map(|p| std::array::from_fn(|i| f32::from(p[i]) / 255.0)).collect(),
                    None => vec![[0.0; 4]; (TS * TS) as usize],
                });
            }
        }
    }

    /// Whether the tile holds any part of the document.
    fn inside(&self, c: TileCoord) -> bool {
        c.tx >= 0 && c.ty >= 0 && c.tx * TS < self.doc_w && c.ty * TS < self.doc_h
    }

    /// Calls `f(tile, offset in tile, offset in rect, run length)` for every row piece of `r`.
    fn runs(&self, r: Rect, mut f: impl FnMut(TileCoord, usize, usize, usize)) {
        for y in r.y.max(-OUTSIDE)..(r.y + r.h).min(self.doc_h + OUTSIDE) {
            let mut x = r.x.max(-OUTSIDE);
            let end = (r.x + r.w).min(self.doc_w + OUTSIDE);
            while x < end {
                let run = (TS - x.rem_euclid(TS)).min(end - x);
                f(
                    TileCoord::new(x.div_euclid(TS), y.div_euclid(TS)),
                    (y.rem_euclid(TS) * TS + x.rem_euclid(TS)) as usize,
                    ((y - r.y) * r.w + x - r.x) as usize,
                    run as usize,
                );
                x += run;
            }
        }
    }

    fn read(&self, r: Rect) -> Vec<Fx> {
        let mut out = vec![[0.0; 4]; (r.w * r.h) as usize];
        self.runs(r, |c, from, to, n| {
            if let Some(t) = self.tiles.get(&c) {
                out[to..to + n].copy_from_slice(&t[from..from + n]);
            }
        });
        out
    }
}

pub struct Smudge {
    canvas: Canvas,
    /// The whole picture and what the stroke adds to it, when the brush picks up all layers.
    image: Option<(Canvas, Picture)>,
    /// Lightness-map brushes: paint height, `[gray, alpha]`.
    height: HashMap<TileCoord, Vec<[u8; 2]>>,
    last_center: (f64, f64),
    first: bool,
    dulling: bool,
    smear_alpha: bool,
    legacy: bool,
    stamp: bool,
    pub lightness: bool,
    thickness_overlay: bool,
    color_op: Op,
    pub touched: HashSet<TileCoord>,
}

fn over(src: Fx, dst: &mut Fx, k: f32) {
    let sa = src[3] * k;
    if sa <= 0.0 {
        return;
    }
    let na = dst[3] + (1.0 - dst[3]) * sa;
    let t = sa / na;
    for i in 0..3 {
        dst[i] += (src[i] - dst[i]) * t;
    }
    dst[3] = na;
}

fn copy(src: Fx, dst: &mut Fx, k: f32) {
    if k <= 0.0 {
        return;
    }
    if k >= 1.0 {
        *dst = src;
        return;
    }
    let na = dst[3] + (src[3] - dst[3]) * k;
    if na > 0.0 {
        for i in 0..3 {
            let (s, d) = (src[i] * src[3], dst[i] * dst[3]);
            dst[i] = ((d + (s - d) * k) / na).clamp(0.0, 1.0);
        }
    }
    dst[3] = na;
}

fn blend(op: Op, src: Fx, dst: &mut Fx, k: f32) {
    match op {
        Op::Over => over(src, dst, k),
        Op::Copy => copy(src, dst, k),
        _ => {
            let q = |v: Fx| v.map(|c| to_u8(f64::from(c)));
            let mut d = q(*dst);
            op.apply(q(src), &mut d, 255, k, false);
            *dst = d.map(|c| f32::from(c) / 255.0);
        }
    }
}

fn halton(state: &mut (i64, i64), base: i64, max: i32) -> i32 {
    let (n, d) = *state;
    let x = d - n;
    *state = if x == 1 {
        (1, d * base)
    } else {
        let mut y = d / base;
        while x <= y {
            y /= base;
        }
        ((base + 1) * y - x, d)
    };
    let (n, d) = *state;
    ((n * i64::from(max) + d / 2) / d) as i32
}

fn lab(c: Fx) -> [f32; 3] {
    let l = [c[0], c[1], c[2]].map(|v| if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) });
    let x = (0.4361 * l[0] + 0.3851 * l[1] + 0.1431 * l[2]) / 0.9642;
    let y = 0.2225 * l[0] + 0.7169 * l[1] + 0.0606 * l[2];
    let z = (0.0139 * l[0] + 0.0971 * l[1] + 0.7141 * l[2]) / 0.8249;
    let f = |t: f32| if t > 0.008_856 { t.cbrt() } else { 7.787 * t + 16.0 / 116.0 };
    let (x, y, z) = (f(x), f(y), f(z));
    [116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z)]
}

/// `differenceA`, 0..=255.
fn difference(a: Fx, b: Fx) -> f32 {
    let da = (a[3] - b[3]).abs() * 100.0;
    if a[3] <= 0.0 || b[3] <= 0.0 {
        return da;
    }
    let (p, q) = (lab(a), lab(b));
    let d: f32 = (0..3).map(|i| (p[i] - q[i]).powi(2)).sum();
    (d + da * da).sqrt()
}

impl Smudge {
    pub fn new(spec: &KritaBrushSpec, color_op: Op, doc_w: u32, doc_h: u32) -> Self {
        let s = spec.smudge.clone().unwrap_or_default();
        let application = if spec.tip.auto { APPLY_ALPHA } else { spec.tip.application };
        Self {
            canvas: Canvas { tiles: HashMap::new(), doc_w: doc_w as i32, doc_h: doc_h as i32 },
            image: None,
            height: HashMap::new(),
            last_center: (0.0, 0.0),
            first: true,
            dulling: s.dulling,
            smear_alpha: s.smear_alpha,
            legacy: application == APPLY_ALPHA && !s.new_engine,
            stamp: application != APPLY_ALPHA && application != APPLY_LIGHTNESS,
            lightness: application == APPLY_LIGHTNESS,
            thickness_overlay: s.thickness_mode == 2
                && spec.options.get("PaintThickness").is_some_and(|o| o.checked),
            color_op,
            touched: HashSet::new(),
        }
    }

    /// The picture a brush that mixes with all layers picks up (Krita's lightness tips never do).
    pub fn set_picture(&mut self, picture: Picture) {
        if !self.lightness {
            let (doc_w, doc_h) = (self.canvas.doc_w, self.canvas.doc_h);
            self.image = Some((Canvas { tiles: HashMap::new(), doc_w, doc_h }, picture));
        }
    }

    /// Loads the area colors are picked up from.
    fn load_source(&mut self, r: Rect, reader: LayerReader) {
        match &mut self.image {
            Some((canvas, picture)) => canvas.load(r, &|c| picture.get(&c).cloned()),
            None => self.canvas.load(r, reader),
        }
    }

    fn source(&self) -> &Canvas {
        self.image.as_ref().map_or(&self.canvas, |i| &i.0)
    }

    pub fn reset(&mut self) {
        self.canvas.tiles.clear();
        if let Some(i) = &mut self.image {
            i.0.tiles.clear();
        }
        self.height.clear();
        self.first = true;
        self.last_center = (0.0, 0.0);
    }

    /// Paints one dab. `selection(tile)` gives the selection mask of a tile, if any.
    pub fn paint(
        &mut self,
        d: &PlacedDab,
        r: &SmudgeRates,
        reader: LayerReader,
        selection: &mut dyn FnMut(TileCoord) -> Option<Arc<Vec<u8>>>,
        alpha_locked: bool,
        pending: &mut HashSet<TileCoord>,
    ) {
        let dst = Rect { x: d.x, y: d.y, w: d.dab.w as i32, h: d.dab.h as i32 };
        let center = (f64::from(dst.x) + f64::from(dst.w) / 2.0, f64::from(dst.y) + f64::from(dst.h) / 2.0);
        let src = Rect {
            x: dst.x + qround(self.last_center.0 - center.0),
            y: dst.y + qround(self.last_center.1 - center.1),
            ..dst
        };
        self.last_center = center;
        if std::mem::take(&mut self.first) {
            return;
        }
        self.canvas.load(dst, reader);
        self.load_source(dst, reader);
        self.load_source(src, reader);

        let paint: Fx = std::array::from_fn(|i| f32::from(r.paint[i]) / 255.0);
        let (color_k, smudge_k, final_k);
        let smear_op = if self.legacy || self.smear_alpha { Op::Copy } else { Op::Over };
        if self.legacy {
            color_k = ((1.0 - r.max_smudge).max(0.2) * r.color * r.opacity).clamp(0.0, 1.0);
            smudge_k = 1.0;
            final_k = (r.smudge * r.opacity).clamp(0.0, 1.0);
        } else {
            color_k = r.color * r.color * r.opacity;
            smudge_k = if self.dulling { 0.8 } else { 1.0 } * r.smudge * r.opacity;
            final_k = 1.0;
        }
        let final_op = if self.legacy && !self.smear_alpha { Op::Over } else { Op::Copy };
        let (color_k, smudge_k, final_k) = (color_k as f32, smudge_k as f32, final_k as f32);

        let whole = matches!(smear_op, Op::Copy) && (smudge_k - 1.0).abs() < 1e-6;
        let mut buf;
        if self.dulling {
            let mut fill = self.sample(src, r.radius, reader, &d.dab);
            let fused = color_k > 0.0
                && !self.stamp
                && (matches!((smear_op, self.color_op), (Op::Over, Op::Over)) || whole);
            if fused {
                blend(self.color_op, paint, &mut fill, color_k);
            }
            if whole {
                buf = vec![fill; (dst.w * dst.h) as usize];
            } else {
                buf = self.source().read(dst);
                buf.par_iter_mut().with_min_len(4096).for_each(|p| blend(smear_op, fill, p, smudge_k));
            }
            if color_k > 0.0 && !fused {
                self.tint(&mut buf, paint, &d.dab, color_k);
            }
        } else {
            let from = self.source().read(src);
            if whole {
                buf = from;
            } else {
                buf = self.source().read(dst);
                buf.par_iter_mut()
                    .with_min_len(4096)
                    .zip(from.par_iter().with_min_len(4096))
                    .for_each(|(p, s)| blend(smear_op, *s, p, smudge_k));
            }
            if color_k > 0.0 {
                self.tint(&mut buf, paint, &d.dab, color_k);
            }
        }

        // Onto the layer through the dab's mask and the selection.
        let mut runs = Vec::new();
        self.canvas.runs(dst, |c, to, from, n| runs.push((c, to, from, n)));
        let mut sel_tile: (Option<TileCoord>, Option<Arc<Vec<u8>>>) = (None, None);
        let height_k = r.opacity
            * if self.thickness_overlay { (r.smudge - 0.01) + (1.0 - (r.smudge - 0.01)) * r.thickness } else { 1.0 };
        let thick = (r.thickness * 255.0).round() as i32;
        for (c, to, from, n) in runs {
            if sel_tile.0 != Some(c) {
                if self.canvas.inside(c) {
                    sel_tile = (Some(c), selection(c));
                    self.touched.insert(c);
                    pending.insert(c);
                } else {
                    sel_tile = (Some(c), None);
                }
            }
            let sel = sel_tile.1.as_deref().map(|s| &s[to..to + n]);
            let mask = &d.dab.px[from..from + n];
            let image = self.image.as_mut().and_then(|i| i.0.tiles.get_mut(&c));
            for tile in self.canvas.tiles.get_mut(&c).into_iter().chain(image) {
            for (k, (p, m)) in tile[to..to + n].iter_mut().zip(mask).enumerate() {
                let mut a = u32::from(m[3]);
                if let Some(s) = sel {
                    a = u32::from(mul255(a as u8, s[k]));
                }
                if a == 0 {
                    continue;
                }
                let old = p[3];
                blend(final_op, buf[from + k], p, final_k * a as f32 / 255.0);
                if alpha_locked {
                    p[3] = old;
                }
            }
            }
            if self.lightness {
                let h = self.height.entry(c).or_insert_with(|| vec![[0; 2]; (TS * TS) as usize]);
                for (k, (p, m)) in h[to..to + n].iter_mut().zip(mask).enumerate() {
                    let mut g = i32::from(m[0]);
                    if r.thickness < 1.0 {
                        let v = g - 127;
                        let scaled = i32::from(mul255(v.unsigned_abs().min(255) as u8, thick.clamp(0, 255) as u8));
                        g = (127 + if v >= 0 { scaled } else { -scaled }).clamp(0, 255);
                    }
                    let mut px = [p[0], p[0], p[0], p[1]];
                    Op::Over.apply([g as u8, g as u8, g as u8, m[3]], &mut px, sel.map_or(255, |s| s[k]), height_k as f32, false);
                    *p = [px[0], px[3]];
                }
            }
        }
    }

    /// `blendInColorRate`.
    fn tint(&self, buf: &mut [Fx], paint: Fx, dab: &Dab, k: f32) {
        let op = self.color_op;
        if self.stamp {
            buf.par_iter_mut().with_min_len(4096).zip(dab.px.par_iter().with_min_len(4096)).for_each(|(p, s)| {
                blend(op, std::array::from_fn(|i| f32::from(s[i]) / 255.0), p, k);
            });
        } else {
            buf.par_iter_mut().with_min_len(4096).for_each(|p| blend(op, paint, p, k));
        }
    }

    /// `sampleColor`: a quasi-random average of what lies under the brush.
    fn sample(&mut self, src: Rect, radius: f64, reader: LayerReader, mask: &Dab) -> Fx {
        let mut radius = if self.legacy { radius } else { radius.min(1.0) };
        let (cx, cy) = ((2 * src.x + src.w - 1) / 2, (2 * src.y + src.h - 1) / 2);
        loop {
            let rect = if radius > 0.0 {
                let k = 0.5 * (radius - 1.0);
                let (gx, gy) = ((f64::from(src.w) * k) as i32, (f64::from(src.h) * k) as i32);
                let (mut x0, mut y0) = (src.x - gx, src.y - gy);
                let (mut x1, mut y1) = (src.x + src.w + gx, src.y + src.h + gy);
                if x1 <= x0 || y1 <= y0 {
                    (x0, y0, x1, y1) = (cx, cy, cx + 1, cy + 1);
                }
                (x0, y0) = (x0.min(cx), y0.min(cy));
                (x1, y1) = (x1.max(cx + 1), y1.max(cy + 1));
                Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
            } else {
                Rect { x: cx, y: cy, w: 1, h: 1 }
            };
            self.load_source(rect, reader);
            let total = rect.w * rect.h;
            let first = total.min(qround(0.02 * f64::from(total)).max(64));
            let (mut hs, mut vs) = ((0i64, 1i64), (0i64, 1i64));
            // Color times alpha, alpha, weight.
            let mut sum = ([0f64; 3], 0f64, 0f64);
            let canvas = self.source();
            let legacy = self.legacy;
            let mut take = |n: i32, sum: &mut ([f64; 3], f64, f64)| {
                for _ in 0..n {
                    let x = rect.x + halton(&mut hs, 2, rect.w - 1);
                    let y = rect.y + halton(&mut vs, 3, rect.h - 1);
                    let w = if legacy {
                        1.0
                    } else {
                        let (mx, my) = (x - src.x, y - src.y);
                        if mx < 0 || my < 0 || mx >= src.w || my >= src.h {
                            0.0
                        } else {
                            f64::from(mask.px[(my * src.w + mx) as usize][3])
                        }
                    };
                    sum.2 += w;
                    if let Some(t) = canvas.tiles.get(&TileCoord::new(x.div_euclid(TS), y.div_euclid(TS))) {
                        let p = t[(y.rem_euclid(TS) * TS + x.rem_euclid(TS)) as usize];
                        let a = f64::from(p[3]) * w;
                        for i in 0..3 {
                            sum.0[i] += f64::from(p[i]) * a;
                        }
                        sum.1 += a;
                    }
                }
            };
            let mixed = |s: &([f64; 3], f64, f64)| -> Fx {
                if s.1 <= 0.0 || s.2 <= 0.0 {
                    [0.0; 4]
                } else {
                    [(s.0[0] / s.1) as f32, (s.0[1] / s.1) as f32, (s.0[2] / s.1) as f32, (s.1 / s.2) as f32]
                }
            };
            take(first, &mut sum);
            let mut color = mixed(&sum);
            let mut left = total - first;
            while left > 0 {
                let n = left.min(16);
                take(n, &mut sum);
                let last = std::mem::replace(&mut color, mixed(&sum));
                if difference(color, last) < 2.5 {
                    break;
                }
                left -= n;
            }
            if legacy || sum.2 >= 128.0 || radius >= 1.0 {
                return color;
            }
            radius = (radius + 0.05).min(1.0);
        }
    }

    /// Final straight RGBA8 of a tile.
    pub fn tile(&self, c: TileCoord) -> Vec<u8> {
        let Some(t) = self.canvas.tiles.get(&c) else { return vec![0; (TS * TS * 4) as usize] };
        let height = self.height.get(&c);
        let (w, h) = (self.canvas.doc_w - c.tx * TS, self.canvas.doc_h - c.ty * TS);
        t.iter()
            .enumerate()
            .flat_map(|(i, p)| {
                if i as i32 % TS >= w || i as i32 / TS >= h {
                    return [0; 4];
                }
                let mut p = *p;
                if let Some([g, a]) = height.map(|h| h[i]) {
                    if a > 0 {
                        let l = (p[0].max(p[1]).max(p[2]) + p[0].min(p[1]).min(p[2])) * 0.5;
                        let m = (f32::from(g) / 255.0 - 0.5) * f32::from(a) / 255.0 + 0.5;
                        let b = 4.0 * l - 1.0;
                        let target = ((1.0 - b) * m * m + b * m).clamp(0.0, 1.0);
                        let rgb = set_lightness([p[0], p[1], p[2]], target, l);
                        p = [rgb[0], rgb[1], rgb[2], p[3]];
                    }
                }
                p.map(|v| to_u8(f64::from(v)))
            })
            .collect()
    }
}
