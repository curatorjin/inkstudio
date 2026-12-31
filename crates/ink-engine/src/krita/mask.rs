//! Generated tips (`KisAutoBrush` and its six mask generators).
//!
//! Krita has a vectorized single-precision path for ordinary tips and a scalar one for small or
//! spiked tips; both are kept because their rounding differs.

use super::curve::CubicCurve;
use super::info::Rng;
use super::spec::KritaTip;
use rayon::prelude::*;
use std::f64::consts::{PI, SQRT_2};

/// Error function (series near zero, continued fraction in the tails).
pub fn erf(x: f64) -> f64 {
    let a = x.abs();
    let v = if a < 2.5 {
        let (mut term, mut sum, mut n) = (a, a, 0.0);
        while term.abs() > 1e-17 * sum.abs() && n < 200.0 {
            n += 1.0;
            term *= -a * a / n;
            sum += term / (2.0 * n + 1.0);
        }
        sum * 2.0 / PI.sqrt()
    } else if a < 6.0 {
        let mut f = 0.0;
        for k in (1..=60).rev() {
            f = f64::from(k) * 0.5 / (a + f);
        }
        1.0 - (-a * a).exp() / PI.sqrt() / (a + f)
    } else {
        1.0
    };
    if x < 0.0 { -v } else { v }
}

/// The approximation Krita's vector path uses (Abramowitz & Stegun 7.1.26).
#[inline(always)]
fn erf_fast(x: f32) -> f32 {
    let a = x.abs();
    let t = 1.0 / (1.0 + 0.327_591_1 * a);
    let y = 1.0
        - (((((1.061_405_4 * t - 1.453_152) * t) + 1.421_413_8) * t - 0.284_496_74) * t + 0.254_829_6)
            * t
            * (-a * a).exp();
    if x < 0.0 { -y } else { y }
}

#[derive(Clone, Copy, PartialEq)]
enum Shape {
    Circle,
    Rect,
    GaussCircle,
    GaussRect,
    CurveCircle,
    CurveRect,
}

/// A tip at one size, before scale/rotation of a dab.
pub struct AutoTip {
    shape: Shape,
    diameter: f64,
    ratio: f64,
    hfade: f64,
    vfade: f64,
    spikes: i32,
    antialias: bool,
    curve: CubicCurve,
    curve_res: usize,
    curve_table: Vec<f64>,
    pub randomness: f64,
    pub density: f64,
}

/// Values depending on the dab.
struct Coeffs {
    w: f64,
    h: f64,
    xc: f64,
    yc: f64,
    fx: f64,
    fy: f64,
    // gauss circle
    g_center: f64,
    g_alpha: f64,
    g_dist: f64,
    g_ycoef: f64,
    // gauss rect
    xfade: f64,
    yfade: f64,
    hw: f64,
    hh: f64,
    // 1D edge fade
    radius: f64,
    start: f64,
    start_value: f64,
    fade_coeff: f64,
    cs: f64,
    ss: f64,
}

impl AutoTip {
    pub fn new(t: &KritaTip, diameter: f64) -> Self {
        let shape = match (t.generator.as_str(), t.rect) {
            ("soft", false) => Shape::CurveCircle,
            ("soft", true) => Shape::CurveRect,
            ("gauss", false) => Shape::GaussCircle,
            ("gauss", true) => Shape::GaussRect,
            (_, true) => Shape::Rect,
            _ => Shape::Circle,
        };
        let curve = if t.softness_curve.is_empty() {
            CubicCurve::identity()
        } else {
            CubicCurve::parse(&t.softness_curve)
        };
        let height = if t.spikes == 2 { diameter * t.ratio } else { diameter };
        let curve_res = ((diameter.max(height) * 4.0).round().max(1.0) as usize).min(65_000);
        let extra = if shape == Shape::CurveRect { 1 } else { 2 };
        let curve_table = if matches!(shape, Shape::CurveCircle | Shape::CurveRect) {
            curve.table(curve_res + extra)
        } else {
            Vec::new()
        };
        Self {
            shape,
            diameter,
            ratio: t.ratio,
            hfade: t.hfade,
            vfade: t.vfade,
            spikes: t.spikes.max(2),
            antialias: t.antialias,
            curve,
            curve_res,
            curve_table,
            randomness: t.randomness,
            density: t.density,
        }
    }

    /// Unscaled size in whole pixels (`KisBrush::width/height`).
    pub fn size(&self) -> (i32, i32) {
        let h = if self.spikes == 2 { self.diameter * self.ratio } else { self.diameter };
        (self.diameter.max(1.0) as i32, h.max(1.0) as i32)
    }

    pub fn spikes(&self) -> i32 {
        self.spikes
    }

    fn coeffs(&self, sx: f64, sy: f64, softness: f64, table: &[f64]) -> Coeffs {
        let w = self.diameter * sx;
        let h = self.diameter * self.ratio * sy;
        let soft = 1.0 / softness.max(0.01);
        let fade = |f: f64, size: f64| if f.abs() < 1e-12 { 1.0 } else { 2.0 / (f * size) };
        let mut c = Coeffs {
            w,
            h,
            xc: 2.0 / w,
            yc: 2.0 / h,
            fx: fade(self.hfade, w) * soft,
            fy: fade(self.vfade, h) * soft,
            g_center: 0.0,
            g_alpha: 0.0,
            g_dist: 0.0,
            g_ycoef: sx / (sy * self.ratio),
            xfade: 0.0,
            yfade: 0.0,
            hw: 0.0,
            hh: 0.0,
            radius: 0.0,
            start: 0.0,
            start_value: 0.0,
            fade_coeff: 0.0,
            cs: (-2.0 * PI / f64::from(self.spikes)).cos(),
            ss: (-2.0 * PI / f64::from(self.spikes)).sin(),
        };
        match self.shape {
            Shape::GaussCircle => {
                let mut fade = 1.0 - (self.hfade + self.vfade) / 2.0;
                if fade == 0.0 {
                    fade = 1e-6;
                } else if fade == 1.0 {
                    fade = 1.0 - 1e-6;
                }
                c.g_center = (2.5 * (6761.0 * fade - 10000.0)) / (SQRT_2 * 6761.0 * fade);
                c.g_alpha = 255.0 / (2.0 * erf(c.g_center));
                c.g_dist = SQRT_2 * 12500.0 / (6761.0 * fade * w / 2.0);
                c.radius = 0.5 * w;
                c.start = (c.radius - 1.0).max(0.0);
                c.start_value = f64::from(gauss_circle(&c, c.start));
                c.fade_coeff = (255.0 - c.start_value).max(0.0) / (c.radius - c.start);
            }
            Shape::CurveCircle => {
                c.radius = 1.0;
                let xf = ((1.0 / c.xc - 1.0) * c.xc).max(0.0);
                let yf = ((1.0 / c.yc - 1.0) * c.yc).max(0.0);
                c.start = (0.5 * (xf + yf)).powi(2);
                c.start_value = f64::from(curve_circle(table, self.curve_res, c.start));
                c.fade_coeff = (255.0 - c.start_value).max(0.0) / (c.radius - c.start);
            }
            Shape::GaussRect => {
                let xf = (1.0 - self.hfade / 2.0) * w * 0.1;
                let yf = (1.0 - self.vfade / 2.0) * h * 0.1;
                c.xfade = 1.0 / (SQRT_2 * xf);
                c.yfade = 1.0 / (SQRT_2 * yf);
                c.hw = w * 0.5 - 2.5 * xf;
                c.hh = h * 0.5 - 2.5 * yf;
                c.g_alpha = 255.0 / (4.0 * erf(c.hw * c.xfade) * erf(c.hh * c.yfade));
                if c.g_alpha.is_nan() {
                    c.g_alpha = 0.0;
                }
            }
            _ => {}
        }
        c
    }

    /// Alpha of a `width` x `height` dab whose center is (`cx`, `cy`) in pixel-center coordinates.
    #[allow(clippy::too_many_arguments)]
    pub fn render(
        &self,
        width: usize,
        height: usize,
        cx: f64,
        cy: f64,
        angle: f64,
        sx: f64,
        sy: f64,
        softness: f64,
        rng: &mut Rng,
    ) -> Vec<u8> {
        let mut out = vec![0u8; width * height];
        if self.ratio == 0.0 || self.diameter == 0.0 {
            return out;
        }
        let softened;
        let table: &[f64] = if softness != 1.0 && !self.curve_table.is_empty() {
            softened = self.curve.softened(softness).table(self.curve_table.len());
            &softened
        } else {
            &self.curve_table
        };
        let c = self.coeffs(sx, sy, softness, table);
        let (sina, cosa) = angle.sin_cos();
        let supersample = if self.antialias && (c.w < 10.0 || c.h < 10.0) {
            if c.w < 1.0 || c.h < 1.0 { 6 } else { 3 }
        } else {
            1
        };
        let noisy = self.randomness != 0.0 || self.density != 1.0;
        let vector = supersample == 1 && self.spikes == 2;
        // Values are "how transparent", 0..=255 (fractional on the vector path).
        let row = |y: usize, line: &mut [f32]| {
            if vector {
                let (cosa, sina) = (cosa as f32, sina as f32);
                let y_ = y as f32 - cy as f32;
                let at = |x: usize| {
                    let x_ = x as f32 - cx as f32;
                    (x_ * cosa - sina * y_, x_ * sina + cosa * y_)
                };
                for (block, lane) in line.chunks_mut(8).enumerate() {
                    let skip = self.unfaded_block(&c, block * 8, at);
                    for (i, v) in lane.iter_mut().enumerate() {
                        let (x, y) = at(block * 8 + i);
                        *v = self.fast(&c, table, x, y, skip);
                    }
                }
            } else {
                let inv = 1.0 / f64::from(supersample);
                for (x, v) in line.iter_mut().enumerate() {
                    let mut sum = 0i32;
                    for j in 0..supersample {
                        for i in 0..supersample {
                            let x_ = x as f64 + f64::from(i) * inv - cx;
                            let y_ = y as f64 + f64::from(j) * inv - cy;
                            sum += i32::from(self.exact(&c, table, cosa * x_ - sina * y_, sina * x_ + cosa * y_));
                        }
                    }
                    *v = (sum / (supersample * supersample)) as f32;
                }
            }
        };
        if noisy {
            let mut line = vec![0f32; width];
            for y in 0..height {
                row(y, &mut line);
                for x in 0..width {
                    let mut random = 1.0;
                    if self.randomness != 0.0 {
                        random = (1.0 - self.randomness) + self.randomness * rng.unit();
                    }
                    let value = if vector { f64::from(line[x] * 255.0) } else { f64::from(line[x]) };
                    let mut a = ((255.0 - value) * random) as u8;
                    if self.density != 1.0 && a != 0 && self.density < rng.unit() {
                        a = 0;
                    }
                    out[y * width + x] = a;
                }
            }
            return out;
        }
        let fill = |(y, dst): (usize, &mut [u8])| {
            let mut line = vec![0f32; width];
            row(y, &mut line);
            for (d, v) in dst.iter_mut().zip(&line) {
                *d = if vector { (255.0 * (1.0 - v)).round_ties_even() as u8 } else { (255.0 - v) as u8 };
            }
        };
        if width * height > 16_384 {
            out.par_chunks_mut(width).enumerate().for_each(fill);
        } else {
            out.chunks_mut(width).enumerate().for_each(fill);
        }
        out
    }

    /// Vector path: transparency 0..=1 in single precision.
    #[inline(always)]
    fn fast(&self, c: &Coeffs, table: &[f64], mut x: f32, mut y: f32, skip: [bool; 2]) -> f32 {
        match self.shape {
            Shape::Circle => {
                let n = (x * c.xc as f32).powi(2) + (y * c.yc as f32).powi(2);
                if n > 1.0 {
                    return 1.0;
                }
                if self.antialias {
                    x = x.abs() + 1.0;
                    y = y.abs() + 1.0;
                }
                let nf = (x * c.fx as f32).powi(2) + (y * c.fy as f32).powi(2);
                if nf < 1.0 { 0.0 } else { n * (nf - 1.0) / (nf - n) }
            }
            Shape::Rect => {
                x = x.abs();
                y = y.abs();
                let (nx, ny) = (x * c.xc as f32, y * c.yc as f32);
                if nx > 1.0 || ny > 1.0 {
                    return 1.0;
                }
                if self.antialias {
                    x += 1.0;
                    y += 1.0;
                }
                let (fx, fy) = (x * c.fx as f32, y * c.fy as f32);
                let xn = nx * (fx - 1.0) / (fx - nx);
                let yn = ny * (fy - 1.0) / (fy - ny);
                let mut v = 0.0;
                if fx > 1.0 {
                    v = xn;
                }
                if xn < yn && fy > 1.0 {
                    v = yn;
                }
                v
            }
            Shape::GaussCircle => {
                let d = (x * x + (y * c.g_ycoef as f32).powi(2)).sqrt();
                if let Some(v) = self.edge(c, d) {
                    return v;
                }
                let v = d * c.g_dist as f32;
                let center = c.g_center as f32;
                let mut full = c.g_alpha as f32 * (erf_fast(v + center) - erf_fast(v - center));
                if full < 0.0 {
                    full = 0.0;
                }
                if full > 254.974 {
                    full = 255.0;
                }
                (255.0 - full) / 255.0
            }
            Shape::CurveCircle => {
                let d = (x * c.xc as f32).powi(2) + (y * c.yc as f32).powi(2);
                if let Some(v) = self.edge(c, d) {
                    return v;
                }
                let v = d * self.curve_res as f32;
                let i = v as usize;
                let f = v - i as f32;
                let full = (1.0 - f) * table[i] as f32 + f * table[i + 1] as f32;
                if full >= 1.0 { 0.0 } else { 1.0 - full.max(0.0) }
            }
            Shape::GaussRect => {
                y = y.abs();
                if x.abs() > (0.5 * c.w) as f32 || y > (0.5 * c.h) as f32 {
                    return 1.0;
                }
                let (hw, hh, xf, yf) = (c.hw as f32, c.hh as f32, c.xfade as f32, c.yfade as f32);
                let mut full = 255.0
                    - (c.g_alpha as f32 * (erf_fast((hw + x) * xf) + erf_fast((hw - x) * xf)))
                        * (erf_fast((hh + y) * yf) + erf_fast((hh - y) * yf));
                full = self.edge2(c, full, x, y, skip);
                if full < 0.0 {
                    full = 0.0;
                }
                if full > 254.974 {
                    full = 255.0;
                }
                full / 255.0
            }
            Shape::CurveRect => {
                y = y.abs();
                if x.abs() > (0.5 * c.w) as f32 || y > (0.5 * c.h) as f32 {
                    return 1.0;
                }
                let res = self.curve_res as f32;
                let s = ((x.abs() * c.xc as f32).min(1.0) * res).round_ties_even() as usize;
                let t = ((y * c.yc as f32).min(1.0) * res).round_ties_even() as usize;
                let at = |i: usize| table[i] as f32;
                let r = self.curve_res;
                let mut blend = at(s) * (1.0 - at(r - s)) * at(t) * (1.0 - at(r - t));
                blend = (1.0 - blend) * 255.0;
                blend = self.edge2(c, blend, x, y, skip).max(0.0);
                if blend > 254.974 { 1.0 } else { blend / 255.0 }
            }
        }
    }

    #[inline(always)]
    fn edge(&self, c: &Coeffs, d: f32) -> Option<f32> {
        if d > c.radius as f32 {
            return Some(1.0);
        }
        if self.antialias && d > c.start as f32 {
            return Some((c.start_value as f32 + (d - c.start as f32) * c.fade_coeff as f32) / 255.0);
        }
        None
    }

    /// Krita leaves out the edge fade of a block of 8 pixels when all of them would get it.
    fn unfaded_block(&self, c: &Coeffs, start: usize, at: impl Fn(usize) -> (f32, f32)) -> [bool; 2] {
        if !self.antialias || !matches!(self.shape, Shape::GaussRect | Shape::CurveRect) {
            return [false; 2];
        }
        let (xl, yl) = ((0.5 * c.w) as f32, (0.5 * c.h) as f32);
        let (xs, ys) = ((0.5 * c.w - 1.0) as f32, (0.5 * c.h - 1.0) as f32);
        let mut all = [true; 2];
        for i in start..start + 8 {
            let (x, y) = at(i);
            let (x, y) = (x.abs(), y.abs());
            let fade_x = x > xs && !(x > xl || y > yl);
            all[0] &= fade_x;
            all[1] &= y > ys && !fade_x;
        }
        all
    }

    /// `apply2DFader`.
    #[inline(always)]
    fn edge2(&self, c: &Coeffs, value: f32, x: f32, y: f32, skip: [bool; 2]) -> f32 {
        if !self.antialias {
            return value;
        }
        let (xs, ys) = ((0.5 * c.w - 1.0) as f32, (0.5 * c.h - 1.0) as f32);
        let xa = x.abs();
        let base = value.max(0.0).trunc();
        let along = |first: f32, second: f32| {
            let mut v = base + (255.0 - base) * first;
            if second > 0.0 && v < 255.0 {
                v += (255.0 - v) * second;
            }
            v
        };
        if xa > xs {
            if skip[0] { value } else { along(xa - xs, y - ys) }
        } else if y > ys && !skip[1] {
            along(y - ys, xa - xs)
        } else {
            value
        }
    }

    fn fix_rotation(&self, c: &Coeffs, x: &mut f64, y: &mut f64) {
        if self.spikes > 2 {
            let step = PI / f64::from(self.spikes);
            let mut angle = y.atan2(*x);
            while angle > step {
                let (sx, sy) = (*x, *y);
                *x = c.cs * sx - c.ss * sy;
                *y = c.ss * sx + c.cs * sy;
                angle -= 2.0 * step;
            }
        }
    }

    /// Scalar path: `valueAt`, 0..=255.
    fn exact(&self, c: &Coeffs, table: &[f64], x: f64, y: f64) -> u8 {
        let mut xr = if self.shape == Shape::Rect { x.abs() } else { x };
        let mut yr = y.abs();
        self.fix_rotation(c, &mut xr, &mut yr);
        match self.shape {
            Shape::Circle => {
                let n = (xr * c.xc).powi(2) + (yr * c.yc).powi(2);
                if n > 1.0 {
                    return 255;
                }
                if self.antialias {
                    xr = xr.abs() + 1.0;
                    yr = yr.abs() + 1.0;
                }
                let nf = (xr * c.fx).powi(2) + (yr * c.fy).powi(2);
                if nf < 1.0 { 0 } else { (255.0 * n * (nf - 1.0) / (nf - n)) as u8 }
            }
            Shape::Rect => {
                xr = xr.abs();
                yr = yr.abs();
                let (nx, ny) = (xr * c.xc, yr * c.yc);
                if nx > 1.0 || ny > 1.0 {
                    return 255;
                }
                if self.antialias {
                    xr += 1.0;
                    yr += 1.0;
                }
                let (fx, fy) = (xr * c.fx, yr * c.fy);
                let xn = nx * (fx - 1.0) / (fx - nx);
                let yn = ny * (fy - 1.0) / (fy - ny);
                let mut v = 0.0;
                if fx > 1.0 {
                    v = xn;
                }
                if xn < yn && fy > 1.0 {
                    v = yn;
                }
                (v * 255.0) as u8
            }
            Shape::GaussCircle => {
                let d = (xr * xr + (yr * c.g_ycoef).powi(2)).sqrt();
                self.edge_exact(c, d).unwrap_or_else(|| gauss_circle(c, d))
            }
            Shape::CurveCircle => {
                let d = (xr * c.xc).powi(2) + (yr * c.yc).powi(2);
                self.edge_exact(c, d).unwrap_or_else(|| curve_circle(table, self.curve_res, d))
            }
            Shape::GaussRect => self.edge2_exact(c, xr, yr, |x, y| {
                let v = c.g_alpha
                    * (erf((c.hw + x) * c.xfade) + erf((c.hw - x) * c.xfade))
                    * (erf((c.hh + y) * c.yfade) + erf((c.hh - y) * c.yfade));
                255 - v as u8
            }),
            Shape::CurveRect => self.edge2_exact(c, xr, yr, |x, y| {
                let r = self.curve_res;
                let s = ((x.abs() * c.xc * r as f64).round() as usize).min(r);
                let t = ((y.abs() * c.yc * r as f64).round() as usize).min(r);
                let blend = table[s] * (1.0 - table[r - s]) * table[t] * (1.0 - table[r - t]);
                ((1.0 - blend) * 255.0) as u8
            }),
        }
    }

    fn edge_exact(&self, c: &Coeffs, d: f64) -> Option<u8> {
        if d > c.radius {
            return Some(255);
        }
        (self.antialias && d > c.start).then(|| (c.start_value + (d - c.start) * c.fade_coeff) as u8)
    }

    fn edge2_exact(&self, c: &Coeffs, x: f64, y: f64, base: impl Fn(f64, f64) -> u8) -> u8 {
        let (x, y) = (x.abs(), y.abs());
        let (xl, yl) = (0.5 * c.w, 0.5 * c.h);
        if x > xl || y > yl {
            return 255;
        }
        let b = base(x, y);
        if !self.antialias {
            return b;
        }
        let along = |first: f64, second: f64| {
            let b = f64::from(b);
            let mut v = (b + (255.0 - b) * first) as u8;
            if second > 0.0 && v < 255 {
                let f = f64::from(v);
                v = (f + (255.0 - f) * second) as u8;
            }
            v
        };
        let (dx, dy) = (x - (xl - 1.0), y - (yl - 1.0));
        if dx > 0.0 {
            along(dx, dy)
        } else if dy > 0.0 {
            along(dy, dx)
        } else {
            b
        }
    }
}

fn gauss_circle(c: &Coeffs, d: f64) -> u8 {
    let d = d * c.g_dist;
    255 - (c.g_alpha * (erf(d + c.g_center) - erf(d - c.g_center))) as u8
}

fn curve_circle(table: &[f64], res: usize, d: f64) -> u8 {
    let v = d * res as f64;
    let i = (v as usize).min(table.len() - 2);
    let f = v - i as f64;
    ((1.0 - ((1.0 - f) * table[i] + f * table[i + 1])) * 255.0) as u8
}
