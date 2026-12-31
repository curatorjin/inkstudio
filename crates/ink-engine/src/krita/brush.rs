//! Tips at work: size, hot spot and the pixels of one dab (`KisBrush` and its subclasses).

use super::info::{normalize_angle, DabInfo, Rng};
use super::mask::AutoTip;
use super::qimage::{characteristic_size, image_size, DabShape, Pyramid, Rgba};
use super::spec::{KritaPipeRank, KritaTip};
use std::f64::consts::PI;
use std::sync::Arc;

pub const APPLY_ALPHA: u8 = 0;
pub const APPLY_STAMP: u8 = 1;
pub const APPLY_LIGHTNESS: u8 = 2;
pub const APPLY_GRADIENT: u8 = 3;

/// A rendered dab: straight RGBA8.
#[derive(Debug, Clone, PartialEq)]
pub struct Dab {
    pub w: usize,
    pub h: usize,
    pub px: Vec<[u8; 4]>,
}

enum Source {
    Auto(AutoTip),
    Images { cells: Vec<(Arc<Pyramid>, (usize, usize))>, ranks: Vec<(String, i32, i32)>, scale: f64 },
}

pub struct Tip {
    src: Source,
    /// Size of the (first) tip image at scale 1.
    size: (usize, usize),
    angle: f64,
    pub application: u8,
    pub spacing: f64,
    pub auto_spacing: Option<f64>,
    current: usize,
    pipe_index: Vec<i32>,
}

impl Tip {
    /// `size` = longest side at full pressure, `images` = decoded tip images in order.
    pub fn new(t: &KritaTip, size: f64, angle: f64, spacing: f64, images: &[Arc<TipImage>]) -> Option<Self> {
        let (src, dims) = if t.auto {
            let tip = AutoTip::new(t, size);
            let (w, h) = tip.size();
            (Source::Auto(tip), (w as usize, h as usize))
        } else {
            let first = images.first()?;
            let dims = first.size;
            let scale = size / dims.0.max(dims.1) as f64;
            let cells = images.iter().map(|i| (Arc::clone(&i.pyramid), i.size)).collect();
            (Source::Images { cells, ranks: pipe_ranks(&t.pipe, images.len()), scale }, dims)
        };
        let ranks = match &src {
            Source::Images { ranks, .. } => ranks.len(),
            Source::Auto(_) => 0,
        };
        Some(Self {
            src,
            size: dims,
            angle,
            application: if t.auto { APPLY_ALPHA } else { t.application },
            spacing: spacing.max(0.02),
            auto_spacing: t.auto_spacing.then_some(t.auto_spacing_coeff),
            current: 0,
            pipe_index: vec![0; ranks],
        })
    }

    fn scale(&self) -> f64 {
        match &self.src {
            Source::Auto(_) => 1.0,
            Source::Images { scale, .. } => *scale,
        }
    }

    pub fn is_auto(&self) -> bool {
        matches!(self.src, Source::Auto(_))
    }

    pub fn is_one_pixel(&self) -> bool {
        self.size == (1, 1)
    }

    pub fn too_small(&self, scale: f64) -> bool {
        let s = scale * self.scale();
        s * (self.size.0 as f64) < 0.01 || s * (self.size.1 as f64) < 0.01
    }

    fn normalized(&self, s: DabShape) -> DabShape {
        let ratio = match &self.src {
            Source::Auto(a) if a.spikes() > 2 => 1.0,
            _ => s.ratio,
        };
        DabShape::new(s.scale * self.scale(), ratio, normalize_angle(s.rotation + self.angle))
    }

    pub fn characteristic_size(&self, s: DabShape) -> (f64, f64) {
        characteristic_size(self.size, self.normalized(s))
    }

    pub fn hot_spot(&self, s: DabShape) -> (f64, f64) {
        let (w, h) = self.characteristic_size(s);
        (w.max(1.0) / 2.0, h.max(1.0) / 2.0)
    }

    /// Pixel size of the current cell's mask.
    pub fn mask_size(&self, s: DabShape, sub: (f64, f64)) -> (usize, usize) {
        let size = match &self.src {
            Source::Images { cells, .. } => cells[self.current].1,
            Source::Auto(_) => self.size,
        };
        image_size(size, self.normalized(s), sub)
    }

    /// Mask size of the first cell (scatter uses it).
    pub fn first_mask_size(&self, s: DabShape) -> (usize, usize) {
        image_size(self.size, self.normalized(s), (0.0, 0.0))
    }

    pub fn supports_caching(&self) -> bool {
        match &self.src {
            Source::Auto(a) => a.density == 1.0 && a.randomness == 0.0,
            Source::Images { .. } => true,
        }
    }

    pub fn index(&self) -> usize {
        self.current
    }

    /// Angular pipes only paint after the pen moved.
    pub fn can_paint(&self, i: &DabInfo) -> bool {
        match &self.src {
            Source::Images { ranks, .. } if ranks.iter().any(|r| r.0 == "angular") => i.drawing_distance() >= 0.5,
            _ => true,
        }
    }

    /// `prepareForSeqNo`: picks the pipe image of dab number `seq`.
    pub fn prepare(&mut self, seq: i32, i: &DabInfo) {
        let Source::Images { cells, ranks, .. } = &self.src else { return };
        if ranks.is_empty() {
            return;
        }
        let mut sum = 0i64;
        for (k, (mode, rank, count)) in ranks.iter().enumerate() {
            let rank = *rank;
            let old = self.pipe_index[k];
            let idx = match mode.as_str() {
                "incremental" => seq % rank.max(1),
                "random" => ((i.random() * f64::from(rank)) as i32).clamp(0, (rank - 1).max(0)),
                "pressure" => (i.p.pressure * f64::from(rank - 1) + 0.5) as i32,
                "angular" => {
                    let a = normalize_angle(i.drawing_angle(false) + PI / 2.0 + PI / 4.0);
                    (a / (2.0 * PI) * f64::from(rank)) as i32
                }
                "xtilt" => (i.p.x_tilt / 2.0 * f64::from(rank) + 0.5).floor() as i32 + rank / 2,
                "ytilt" => (i.p.y_tilt / 2.0 * f64::from(rank) + 0.5).floor() as i32 + rank / 2,
                "velocity" => {
                    let v = (i.p.speed + 1.0).ln().min(3.0) / 3.0;
                    (v * (f64::from(rank - 1) + 0.5)).round() as i32
                }
                _ => old,
            };
            if matches!(mode.as_str(), "incremental" | "random") {
                self.pipe_index[k] = idx;
            }
            sum += i64::from(*count) * i64::from(idx);
        }
        self.current = ((sum as u32) % (cells.len() as u32)) as usize;
    }

    /// The tip as an image (stamps and lightness/gradient maps).
    fn image(&self, s: DabShape, sub: (f64, f64)) -> Option<Rgba> {
        let Source::Images { cells, scale, .. } = &self.src else { return None };
        let shape = DabShape::new(s.scale * scale, s.ratio, -normalize_angle(s.rotation + self.angle));
        Some(cells[self.current].0.create(shape, sub))
    }

    /// The tip image itself (after its gray adjustments), for lightness-map smudging.
    pub fn render_image(&self, s: DabShape, sub: (f64, f64)) -> Dab {
        let img = self.image(s, sub).unwrap_or_else(|| Rgba::new(1, 1));
        Dab { w: img.w, h: img.h, px: img.px }
    }

    /// Renders the dab filled with `color` (straight RGBA).
    #[allow(clippy::too_many_arguments)]
    pub fn render(
        &self,
        s: DabShape,
        sub: (f64, f64),
        color: [u8; 4],
        softness: f64,
        lightness_strength: f64,
        gradient: &dyn Fn(f64) -> [u8; 4],
        rng: &mut Rng,
    ) -> Dab {
        match &self.src {
            Source::Auto(tip) => {
                let (w, h) = self.mask_size(s, sub);
                let hot = self.hot_spot(s);
                let alpha = tip.render(
                    w,
                    h,
                    hot.0 - 0.5 + sub.0,
                    hot.1 - 0.5 + sub.1,
                    s.rotation + self.angle,
                    s.scale,
                    s.scale * s.ratio,
                    softness,
                    rng,
                );
                let px = alpha.into_iter().map(|a| [color[0], color[1], color[2], mul255(color[3], a)]).collect();
                Dab { w, h, px }
            }
            Source::Images { .. } => {
                let img = self.image(s, sub).unwrap_or_else(|| Rgba::new(1, 1));
                let px = match self.application {
                    APPLY_STAMP => img.px,
                    APPLY_LIGHTNESS => img
                        .px
                        .iter()
                        .map(|&m| lightness_pixel(m, color, lightness_strength))
                        .collect(),
                    APPLY_GRADIENT => img
                        .px
                        .iter()
                        .map(|&m| {
                            let c = gradient(f64::from(m[0]) / 255.0);
                            let a = f64::from(c[3]) / 255.0 * (f64::from(m[3]) / 255.0);
                            [c[0], c[1], c[2], (a * 255.0 + 0.5) as u8]
                        })
                        .collect(),
                    _ => img
                        .px
                        .iter()
                        .map(|&m| [color[0], color[1], color[2], mul255(255 - m[0], m[3])])
                        .collect(),
                };
                Dab { w: img.w, h: img.h, px }
            }
        }
    }
}

/// `KoColorSpaceMaths<quint8>::multiply`.
#[inline(always)]
pub fn mul255(a: u8, b: u8) -> u8 {
    let c = u32::from(a) * u32::from(b) + 0x80;
    (((c >> 8) + c) >> 8) as u8
}

/// `fillGrayBrushWithColorAndLightnessWithStrength` for one pixel.
pub fn lightness_pixel(brush: [u8; 4], color: [u8; 4], strength: f64) -> [u8; 4] {
    let c = color.map(|v| f32::from(v) / 255.0);
    let l = (c[0].max(c[1]).max(c[2]) + c[0].min(c[1]).min(c[2])) * 0.5;
    let b = 4.0 * l - 1.0;
    let a = 1.0 - b;
    let m = (f32::from(brush[0]) / 255.0 - 0.5) * strength as f32 + 0.5;
    let target = (a * m * m + b * m).clamp(0.0, 1.0);
    let rgb = set_lightness([c[0], c[1], c[2]], target, l);
    let q = |v: f32| (v * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
    let alpha = (f32::from(color[3].min(brush[3])) / 255.0 * 255.0) as u8;
    [q(rgb[0]), q(rgb[1]), q(rgb[2]), alpha]
}

/// HSL `setLightness` with Krita's tone mapping.
pub fn set_lightness(mut c: [f32; 3], target: f32, now: f32) -> [f32; 3] {
    let d = target - now;
    for v in &mut c {
        *v += d;
    }
    let hi = c[0].max(c[1]).max(c[2]);
    let lo = c[0].min(c[1]).min(c[2]);
    let l = (hi + lo) * 0.5;
    if lo < 0.0 {
        let k = 1.0 / (l - lo);
        for v in &mut c {
            *v = l + (*v - l) * l * k;
        }
    }
    if hi > 1.0 && hi - l > 1.2e-7 {
        let k = 1.0 / (hi - l);
        for v in &mut c {
            *v = l + (*v - l) * (1.0 - l) * k;
        }
    }
    c
}

/// Rank modes with the number of images one step of each rank skips.
fn pipe_ranks(ranks: &[KritaPipeRank], cells: usize) -> Vec<(String, i32, i32)> {
    let mut out: Vec<(String, i32, i32)> = Vec::new();
    let mut count = cells as i32;
    for r in ranks.iter().take(4) {
        if r.rank > 0 {
            count /= r.rank;
        }
        let mode = if r.rank <= 0 && matches!(r.mode.as_str(), "incremental" | "angular") {
            "constant"
        } else {
            r.mode.as_str()
        };
        out.push((mode.to_string(), r.rank.max(0), count));
    }
    out
}

/// A decoded tip image with its scaled copies, shared between strokes.
pub struct TipImage {
    pub size: (usize, usize),
    pub pyramid: Arc<Pyramid>,
}

impl TipImage {
    /// `adjust` = tip settings, `None` keeps the pixels (plain masks and stamps).
    pub fn new(image: &Rgba, tip: &KritaTip) -> Self {
        let img = if tip.application == APPLY_STAMP { image.clone() } else { adjusted(image, tip) };
        Self { size: (img.w, img.h), pyramid: Arc::new(Pyramid::new(&img)) }
    }
}

fn gray(p: [u8; 4]) -> i32 {
    (i32::from(p[0]) * 11 + i32::from(p[1]) * 16 + i32::from(p[2]) * 5) / 32
}

/// `KisColorfulBrush::brushTipImage`: gray with the tip's own brightness and contrast.
fn adjusted(image: &Rgba, t: &KritaTip) -> Rgba {
    let mid_x = if t.auto_mid_point {
        let (mut sum, mut alpha) = (0i64, 0i64);
        for &p in &image.px {
            sum += (f64::from(gray(p)) * f64::from(p[3]) / 255.0).round() as i64;
            alpha += i64::from(p[3]);
        }
        if alpha == 0 { 0.0 } else { 255.0 * sum as f64 / alpha as f64 }
    } else {
        t.mid_point
    };
    let mut out = image.clone();
    if (mid_x - 127.0).abs() <= 0.1 && t.brightness.abs() < 1e-12 && t.contrast.abs() < 1e-12 {
        for p in &mut out.px {
            let v = gray(*p) as u8;
            *p = [v, v, v, p[3]];
        }
        return out;
    }
    let (b, c) = (t.brightness, t.contrast);
    let mid_y = if b > 0.0 { 127.0 + (255.0 - 127.0) * b } else { 127.0 + 127.0 * b };
    let (mut lo_a, mut hi_a, mut lo_b, mut hi_b) = (0.0, 0.0, 0.0, 255.0);
    if (c - 1.0).abs() > 1e-12 {
        let k = if c > 0.0 { 1.0 / (1.0 - c) } else { 1.0 + c };
        lo_a = mid_y * k / mid_x;
        hi_a = (255.0 - mid_y) * k / (255.0 - mid_x);
        lo_b = mid_y - mid_x * lo_a;
        hi_b = mid_y - mid_x * hi_a;
    }
    for p in &mut out.px {
        let v = f64::from(gray(*p));
        let r = if v >= mid_x {
            (hi_a * v + hi_b).round().min(255.0)
        } else {
            (lo_a * v + lo_b).round().max(0.0)
        };
        let r = r.clamp(0.0, 255.0) as u8;
        *p = [r, r, r, p[3]];
    }
    out
}
