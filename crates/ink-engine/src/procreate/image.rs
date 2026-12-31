//! Gray pictures of tips and grains with smaller copies for sharp shrinking.

pub struct Gray {
    pub w: usize,
    pub h: usize,
    levels: Vec<(usize, usize, Vec<f32>)>,
}

impl Gray {
    pub fn new(w: usize, h: usize, px: Vec<f32>) -> Self {
        let mut levels = vec![(w, h, px)];
        while let Some((w, h, px)) = levels.last().filter(|l| l.0 > 1 || l.1 > 1) {
            let (nw, nh) = (w.div_ceil(2), h.div_ceil(2));
            let mut next = vec![0.0; nw * nh];
            for y in 0..nh {
                let (y0, y1) = (y * 2, (y * 2 + 1).min(h - 1));
                for x in 0..nw {
                    let (x0, x1) = (x * 2, (x * 2 + 1).min(w - 1));
                    next[y * nw + x] = (px[y0 * w + x0] + px[y0 * w + x1] + px[y1 * w + x0] + px[y1 * w + x1]) * 0.25;
                }
            }
            levels.push((nw, nh, next));
        }
        Self { w, h, levels }
    }

    /// Brightness of straight RGBA8 over black.
    pub fn from_rgba(w: usize, h: usize, rgba: impl Iterator<Item = [u8; 4]>, inverted: bool) -> Self {
        let px = rgba
            .map(|p| {
                let l = (0.299 * f32::from(p[0]) + 0.587 * f32::from(p[1]) + 0.114 * f32::from(p[2])) / 255.0;
                (if inverted { 1.0 - l } else { l }) * f32::from(p[3]) / 255.0
            })
            .collect();
        Self::new(w, h, px)
    }

    /// Procreate's own round tips. `softness` 0 is a plain disc, 1 fades from the middle.
    pub fn round(softness: f32) -> Self {
        const N: usize = 512;
        let half = N as f32 / 2.0;
        let px = (0..N * N)
            .map(|i| {
                let (x, y) = ((i % N) as f32 + 0.5 - half, (i / N) as f32 + 0.5 - half);
                let r = x.hypot(y) / half;
                let disc = ((1.0 - r) * half).clamp(0.0, 1.0);
                if softness <= 0.0 {
                    return disc;
                }
                let inner = 1.0 - softness;
                let t = ((r - inner) / softness).clamp(0.0, 1.0);
                disc.min(0.5 + 0.5 * (t * std::f32::consts::PI).cos())
            })
            .collect();
        Self::new(N, N, px)
    }

    fn texel(&self, level: usize, x: i32, y: i32, wrap: bool) -> f32 {
        let (w, h, px) = &self.levels[level];
        let (w, h) = (*w as i32, *h as i32);
        let (x, y) = if wrap {
            (x.rem_euclid(w), y.rem_euclid(h))
        } else if x < 0 || y < 0 || x >= w || y >= h {
            return 0.0;
        } else {
            (x, y)
        };
        px[(y * w + x) as usize]
    }

    fn bilinear(&self, level: usize, u: f32, v: f32, wrap: bool) -> f32 {
        let (w, h, _) = &self.levels[level];
        let (x, y) = (u * *w as f32 - 0.5, v * *h as f32 - 0.5);
        let (x0, y0) = (x.floor(), y.floor());
        let (fx, fy) = (x - x0, y - y0);
        let (x0, y0) = (x0 as i32, y0 as i32);
        let a = self.texel(level, x0, y0, wrap) * (1.0 - fx) + self.texel(level, x0 + 1, y0, wrap) * fx;
        let b = self.texel(level, x0, y0 + 1, wrap) * (1.0 - fx) + self.texel(level, x0 + 1, y0 + 1, wrap) * fx;
        a * (1.0 - fy) + b * fy
    }

    /// Value at `u`, `v` (0 to 1) when one screen pixel covers `step` source pixels.
    pub fn sample(&self, u: f32, v: f32, step: f32, wrap: bool, nearest: bool) -> f32 {
        if nearest {
            return self.texel(0, (u * self.w as f32).floor() as i32, (v * self.h as f32).floor() as i32, wrap);
        }
        let lod = step.max(1.0).log2().min((self.levels.len() - 1) as f32);
        let (l, f) = (lod as usize, lod.fract());
        let a = self.bilinear(l, u, v, wrap);
        if f < 0.01 {
            return a;
        }
        a * (1.0 - f) + self.bilinear(l + 1, u, v, wrap) * f
    }
}
