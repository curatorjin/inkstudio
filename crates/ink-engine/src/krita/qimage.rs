//! The few Qt image operations Krita builds its image tips with. The fixed-point details are kept:
//! they decide the last bits of a scaled or rotated tip.

/// Straight RGBA8 image.
#[derive(Debug, Clone, PartialEq)]
pub struct Rgba {
    pub w: usize,
    pub h: usize,
    pub px: Vec<[u8; 4]>,
}

/// `qPremultiply`.
#[inline(always)]
pub fn premultiply(p: [u8; 4]) -> [u8; 4] {
    let a = u32::from(p[3]);
    let m = |v: u8| {
        let t = u32::from(v) * a;
        ((t + (t >> 8) + 0x80) >> 8) as u8
    };
    [m(p[0]), m(p[1]), m(p[2]), p[3]]
}

/// `qUnpremultiply`.
#[inline(always)]
pub fn unpremultiply(p: [u8; 4]) -> [u8; 4] {
    match p[3] {
        255 => p,
        0 => [0; 4],
        a => {
            let inv = (0x00ff_00ffu32 + u32::from(a) / 2) / u32::from(a);
            let m = |v: u8| ((u32::from(v) * inv + 0x8000) >> 16).min(255) as u8;
            [m(p[0]), m(p[1]), m(p[2]), a]
        }
    }
}

#[inline(always)]
fn lerp256(a: [u8; 4], wa: u32, b: [u8; 4], wb: u32) -> [u8; 4] {
    std::array::from_fn(|i| ((u32::from(a[i]) * wa + u32::from(b[i]) * wb) >> 8) as u8)
}

impl Rgba {
    pub fn new(w: usize, h: usize) -> Self {
        Self { w, h, px: vec![[0; 4]; w * h] }
    }

    pub fn from_bytes(w: usize, h: usize, data: &[u8]) -> Option<Self> {
        (w > 0 && h > 0 && data.len() == w * h * 4)
            .then(|| Self { w, h, px: data.chunks_exact(4).map(|c| [c[0], c[1], c[2], c[3]]).collect() })
    }

    fn map(&self, f: impl Fn([u8; 4]) -> [u8; 4]) -> Self {
        Self { w: self.w, h: self.h, px: self.px.iter().map(|&p| f(p)).collect() }
    }

    /// With a transparent frame of one pixel.
    pub fn bordered(&self) -> Self {
        let mut out = Self::new(self.w + 2, self.h + 2);
        for y in 0..self.h {
            let to = (y + 1) * out.w + 1;
            out.px[to..to + self.w].copy_from_slice(&self.px[y * self.w..(y + 1) * self.w]);
        }
        out
    }

    /// `scaled(w, h, IgnoreAspectRatio, SmoothTransformation)`.
    pub fn scaled(&self, w: usize, h: usize) -> Self {
        if w == self.w && h == self.h {
            return self.clone();
        }
        let pm = self.map(premultiply);
        let out = pm.smooth_scaled(w, h);
        out.map(unpremultiply)
    }

    /// `qSmoothScaleImage` on premultiplied pixels.
    fn smooth_scaled(&self, dw: usize, dh: usize) -> Self {
        let (sw, sh) = (self.w, self.h);
        let points = |s: usize, d: usize| -> Vec<usize> {
            let (s, d) = (s as i64, d as i64);
            let mut val = if d >= s { 0x8000 * s / d - 0x8000 } else { 0 };
            let inc = (s << 16) / d;
            (0..d)
                .map(|_| {
                    let p = (val >> 16).max(0) as usize;
                    val += inc;
                    p
                })
                .collect()
        };
        let weights = |s: usize, d: usize| -> Vec<(i64, i64)> {
            let (s, d) = (s as i64, d as i64);
            let inc = (s << 16) / d;
            if d >= s {
                let mut val = 0x8000 * s / d - 0x8000;
                (0..d)
                    .map(|_| {
                        let pos = val >> 16;
                        let w = if pos < 0 || pos >= s - 1 { 0 } else { (val >> 8) & 0xff };
                        val += inc;
                        (w, 0)
                    })
                    .collect()
            } else {
                let mut val = 0i64;
                let c = ((d << 14) + s - 1) / s;
                (0..d)
                    .map(|_| {
                        let ap = ((0x10000 - (val & 0xffff)) * c) >> 16;
                        val += inc;
                        (ap, c)
                    })
                    .collect()
            }
        };
        let (xs, ys) = (points(sw, dw), points(sh, dh));
        let (xw, yw) = (weights(sw, dw), weights(sh, dh));
        let (up_x, up_y) = (dw >= sw, dh >= sh);
        let at = |x: usize, y: usize| self.px[y.min(sh - 1) * sw + x.min(sw - 1)];
        // Area sum along one axis, 14-bit weights.
        let run = |x: usize, y: usize, step: (usize, usize), (ap, c): (i64, i64)| -> [i64; 4] {
            let (mut x, mut y) = (x, y);
            let p = at(x, y);
            let mut sum: [i64; 4] = std::array::from_fn(|i| i64::from(p[i]) * ap);
            let mut j = (1 << 14) - ap;
            while j > c {
                x += step.0;
                y += step.1;
                let p = at(x, y);
                for i in 0..4 {
                    sum[i] += i64::from(p[i]) * c;
                }
                j -= c;
            }
            let p = at(x + step.0, y + step.1);
            for i in 0..4 {
                sum[i] += i64::from(p[i]) * j;
            }
            sum
        };
        let mut out = Self::new(dw, dh);
        for y in 0..dh {
            for x in 0..dw {
                let (px, py) = (xs[x], ys[y]);
                out.px[y * dw + x] = match (up_x, up_y) {
                    (true, true) => {
                        let (wx, wy) = (xw[x].0 as u32, yw[y].0 as u32);
                        let top = lerp256(at(px, py), 256 - wx, at(px + 1, py), wx);
                        let bottom = lerp256(at(px, py + 1), 256 - wx, at(px + 1, py + 1), wx);
                        lerp256(top, 256 - wy, bottom, wy)
                    }
                    (true, false) => {
                        let a = run(px, py, (0, 1), yw[y]);
                        let b = run(px + 1, py, (0, 1), yw[y]);
                        let w = xw[x].0;
                        std::array::from_fn(|i| ((a[i] * (256 - w) + b[i] * w) >> 22) as u8)
                    }
                    (false, true) => {
                        let a = run(px, py, (1, 0), xw[x]);
                        let b = run(px, py + 1, (1, 0), xw[x]);
                        let w = yw[y].0;
                        std::array::from_fn(|i| ((a[i] * (256 - w) + b[i] * w) >> 22) as u8)
                    }
                    (false, false) => {
                        let (ap, c) = yw[y];
                        let mut sum = [0i64; 4];
                        let mut j = 1 << 14;
                        let mut w = ap;
                        let mut row = py;
                        loop {
                            let r = run(px, row, (1, 0), xw[x]);
                            for i in 0..4 {
                                sum[i] += (r[i] >> 4) * w;
                            }
                            j -= w;
                            if j <= 0 {
                                break;
                            }
                            row += 1;
                            w = c.min(j);
                        }
                        sum.map(|v| (v >> 24) as u8)
                    }
                };
            }
        }
        out
    }

    /// Draws `self` through `m` = [m11, m12, m21, m22, dx, dy] with `SmoothPixmapTransform` onto a
    /// transparent image. Qt works on 16-bit premultiplied channels here, so only the end is rounded.
    fn draw_transformed(&self, m: [f64; 6], w: usize, h: usize) -> Self {
        let mut out = Self::new(w, h);
        let det = m[0] * m[3] - m[1] * m[2];
        if det == 0.0 || !det.is_finite() {
            return out;
        }
        let inv = [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det];
        let idx = (m[2] * m[5] - m[3] * m[4]) / det;
        let idy = (m[1] * m[4] - m[0] * m[5]) / det;
        const ONE: f64 = 65536.0;
        let (fdx, fdy) = ((inv[0] * ONE) as i64, (inv[1] * ONE) as i64);
        let (mx, my) = (self.w as i64 - 1, self.h as i64 - 1);
        for y in 0..h {
            let cy = y as f64 + 0.5;
            let mut fx = ((inv[2] * cy + inv[0] * 0.5 + idx) * ONE) as i64 - 0x8000;
            let mut fy = ((inv[3] * cy + inv[1] * 0.5 + idy) * ONE) as i64 - 0x8000;
            for x in 0..w {
                let (sx, sy) = (fx >> 16, fy >> 16);
                if sx >= -1 && sy >= -1 && sx <= mx && sy <= my {
                    let (x1, y1) = (sx.clamp(0, mx) as usize, sy.clamp(0, my) as usize);
                    let (x2, y2) = ((sx + 1).clamp(0, mx) as usize, (sy + 1).clamp(0, my) as usize);
                    let (wx, wy) = ((fx & 0xffff) as f32 / 65536.0, (fy & 0xffff) as f32 / 65536.0);
                    let mut sum = [0f32; 4];
                    for (p, k) in [
                        (self.px[y1 * self.w + x1], (1.0 - wx) * (1.0 - wy)),
                        (self.px[y1 * self.w + x2], wx * (1.0 - wy)),
                        (self.px[y2 * self.w + x1], (1.0 - wx) * wy),
                        (self.px[y2 * self.w + x2], wx * wy),
                    ] {
                        let a = f32::from(p[3]) * k;
                        sum[0] += f32::from(p[0]) * a;
                        sum[1] += f32::from(p[1]) * a;
                        sum[2] += f32::from(p[2]) * a;
                        sum[3] += a;
                    }
                    let a = sum[3];
                    // `as` keeps the sums inside a byte.
                    let c = |v: f32| (v / a + 0.5) as u8;
                    let alpha = (a + 0.5) as u8;
                    if alpha > 0 {
                        out.px[y * w + x] = [c(sum[0]), c(sum[1]), c(sum[2]), alpha];
                    }
                }
                fx += fdx;
                fy += fdy;
            }
        }
        out
    }
}

/// `KisQImagePyramid`.
pub struct Pyramid {
    size: (usize, usize),
    base_scale: f64,
    levels: Vec<Level>,
}

struct Level {
    size: (usize, usize),
    image: Rgba,
    /// The same with a transparent frame.
    framed: Rgba,
}

/// Scale (x), y/x ratio and rotation of a dab.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DabShape {
    pub scale: f64,
    pub ratio: f64,
    pub rotation: f64,
}

impl DabShape {
    pub fn new(scale: f64, ratio: f64, rotation: f64) -> Self {
        Self { scale, ratio, rotation }
    }
}

type Matrix = [f64; 6];

fn map_rect(m: &Matrix, w: f64, h: f64) -> (f64, f64, f64, f64) {
    let p = [(0.0, 0.0), (w, 0.0), (0.0, h), (w, h)]
        .map(|(x, y)| (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]));
    let x0 = p.iter().map(|q| q.0).fold(f64::MAX, f64::min);
    let x1 = p.iter().map(|q| q.0).fold(f64::MIN, f64::max);
    let y0 = p.iter().map(|q| q.1).fold(f64::MAX, f64::min);
    let y1 = p.iter().map(|q| q.1).fold(f64::MIN, f64::max);
    (x0, y0, x1 - x0, y1 - y0)
}

fn base_transform(s: DabShape, sub: (f64, f64), w: f64, h: f64) -> Matrix {
    let (sx, sy) = (s.scale, s.scale * s.ratio);
    let mut m = [sx, 0.0, 0.0, sy, 0.0, 0.0];
    if s.rotation != 0.0 && !s.rotation.is_nan() {
        let (sin, cos) = s.rotation.sin_cos();
        m = [sx * cos, sx * sin, -sy * sin, sy * cos, 0.0, 0.0];
        let (x, y, _, _) = map_rect(&m, w, h);
        m[4] -= x;
        m[5] -= y;
    }
    m[4] += sub.0;
    m[5] += sub.1;
    m
}

/// `KisQImagePyramid::imageSize`.
pub fn image_size(size: (usize, usize), s: DabShape, sub: (f64, f64)) -> (usize, usize) {
    let (w, h) = (size.0 as f64, size.1 as f64);
    let (mut x, mut y, mut rw, mut rh) = map_rect(&base_transform(s, sub, w, h), w, h);
    if !(rw > 0.0 && rh > 0.0) {
        return (1, 1);
    }
    // Assigning left/top keeps the right/bottom edge.
    if x < 1e-6 {
        rw += x;
        x = 0.0;
    }
    if y < 1e-6 {
        rh += y;
        y = 0.0;
    }
    if (rw - rw.round()).abs() < 1e-6 {
        rw = rw.round();
    }
    if (rh - rh.round()).abs() < 1e-6 {
        rh = rh.round();
    }
    (((x + rw).ceil() as usize).max(1), ((y + rh).ceil() as usize).max(1))
}

/// `KisQImagePyramid::characteristicSize`.
pub fn characteristic_size(size: (usize, usize), s: DabShape) -> (f64, f64) {
    let (w, h) = (size.0 as f64, size.1 as f64);
    let r = map_rect(&base_transform(s, (0.0, 0.0), w, h), w, h);
    (r.2, r.3)
}

impl Pyramid {
    pub fn new(base: &Rgba) -> Self {
        let mut p = Self { size: (base.w, base.h), base_scale: 1.0, levels: Vec::new() };
        let mut scale = 8.0;
        while scale > 1.0 {
            let s = p.scaled_size(scale);
            if s.0 <= 512 || s.1 <= 512 {
                if p.levels.is_empty() {
                    p.base_scale = scale;
                }
                p.push(base.scaled(s.0, s.1));
            }
            scale *= 0.5;
        }
        p.push(base.clone());
        scale = 0.5;
        loop {
            let s = p.scaled_size(scale);
            if s.0 == 0 || s.1 == 0 {
                break;
            }
            p.push(base.scaled(s.0, s.1));
            scale *= 0.5;
        }
        p
    }

    fn scaled_size(&self, scale: f64) -> (usize, usize) {
        ((self.size.0 as f64 * scale).round() as usize, (self.size.1 as f64 * scale).round() as usize)
    }

    fn push(&mut self, image: Rgba) {
        let framed = image.bordered();
        self.levels.push(Level { size: (image.w, image.h), image, framed });
    }

    pub fn create(&self, s: DabShape, sub: (f64, f64)) -> Rgba {
        let mut level_scale = self.base_scale;
        let mut level = 0;
        while (0.5 * level_scale > s.scale || (0.5 * level_scale - s.scale).abs() < 1e-6)
            && level + 1 < self.levels.len()
        {
            level_scale *= 0.5;
            level += 1;
        }
        let lv = &self.levels[level];
        let (w, h) = image_size(self.size, s, sub);
        let scale_x = s.scale / (lv.size.0 as f64 / self.size.0 as f64);
        let scale_y = s.scale * s.ratio / (lv.size.1 as f64 / self.size.1 as f64);
        let shape = DabShape::new(scale_x, scale_y / scale_x, s.rotation);
        let mut m = base_transform(shape, sub, lv.size.0 as f64, lv.size.1 as f64);
        let near = |a: f64, b: f64| (a - b).abs() <= 1e-12;
        let plain = near(m[0], 1.0) && near(m[3], 1.0) && near(m[1], 0.0) && near(m[2], 0.0);
        if plain && near(m[4], 0.0) && near(m[5], 0.0) {
            return lv.image.clone();
        }
        if plain {
            // Krita nudges the scale so that Qt does not fall back to a plain blit.
            let k = 1.0 - 10.0 * f64::EPSILON;
            m = m.map(|v| v * k);
        }
        // The level carries a border of one pixel.
        let (dx, dy) = (-m[0] - m[2], -m[1] - m[3]);
        m[4] += dx;
        m[5] += dy;
        lv.framed.draw_transformed(m, w, h)
    }
}
