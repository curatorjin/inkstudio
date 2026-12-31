//! Pattern texture (`KisTextureOption`, `KisTextureMaskInfo`).

use super::brush::{lightness_pixel, Dab};
use super::composite::{to_u8, MaskOp};
use super::info::Rng;
use super::qimage::Rgba;
use super::spec::KritaTexture;

const LIGHTNESS: u8 = 2;
const GRADIENT: u8 = 3;

pub struct Texture {
    w: i32,
    h: i32,
    /// Mask value and pattern alpha.
    mask: Vec<[u8; 2]>,
    offset: (i32, i32),
    mode: u8,
    soft: bool,
}

impl Texture {
    pub fn new(t: &KritaTexture, image: &Rgba, rng: &mut Rng) -> Self {
        let scaled;
        let img = if t.scale != 0.0 && (t.scale - 1.0).abs() > 1e-12 {
            let side = |v: usize| (v as f64 * t.scale).round().max(2.0);
            let (tw, th) = (side(image.w), side(image.h));
            // Qt keeps the aspect ratio inside the wanted box.
            let rw = (th as i64 * image.w as i64 / image.h as i64) as f64;
            let (w, h) = if rw <= tw { (rw, th) } else { (tw, (tw as i64 * image.h as i64 / image.w as i64) as f64) };
            scaled = image.scaled(w.max(1.0) as usize, h.max(1.0) as usize);
            &scaled
        } else {
            image
        };
        let has_alpha = img.px.iter().any(|p| p[3] != 255);
        let keep_alpha = has_alpha && matches!(t.mode, LIGHTNESS | GRADIENT);
        let np = t.neutral_point;
        let mask = img
            .px
            .iter()
            .map(|p| {
                let gray = f64::from((i32::from(p[0]) * 11 + i32::from(p[1]) * 16 + i32::from(p[2]) * 5) / 32) / 255.0;
                // Krita keeps the value in single precision between the steps; the cut-offs depend on it.
                let a = (f64::from(p[3]) / 255.0) as f32;
                let mut m = if keep_alpha { gray } else { gray * f64::from(a) + f64::from(1.0 - a) } as f32;
                m = (f64::from(m) - t.brightness) as f32;
                m = (((f64::from(m) - 0.5) * t.contrast + 0.5) as f32).clamp(0.0, 1.0);
                if t.invert {
                    m = 1.0 - m;
                }
                let v = f64::from(m);
                let mut m = f64::from(if np == 1.0 || (np != 0.0 && v <= np) {
                    v / (2.0 * np)
                } else {
                    0.5 + (v - np) / (2.0 - 2.0 * np)
                } as f32);
                let (lo, hi) = (f64::from(t.cutoff_left) / 255.0, f64::from(t.cutoff_right) / 255.0);
                if m < lo || m > hi {
                    match t.cutoff_policy {
                        1 => m = 0.0,
                        2 => m = 1.0,
                        _ => {}
                    }
                }
                [to_u8(m), if keep_alpha { p[3] } else { 255 }]
            })
            .collect();
        let (w, h) = (img.w as i32, img.h as i32);
        let mut offset = |random: bool, fixed: i32, size: i32| {
            if random { ((rng.unit() * f64::from(size)) as i32).min(size - 1) } else { fixed }
        };
        let ox = offset(t.random_offset_x, t.offset_x, w);
        let oy = offset(t.random_offset_y, t.offset_y, h);
        Self { w, h, mask, offset: (ox, oy), mode: t.mode, soft: t.soft }
    }

    /// Applies the pattern to a dab whose top left corner is (`x`, `y`) in the document.
    pub fn apply(&self, dab: &mut Dab, x: i32, y: i32, strength: f64, gradient: &dyn Fn(f64) -> [u8; 4]) {
        let op = MaskOp::from_texturing_mode(self.mode);
        // Strength is the same for the whole dab, so each pair of bytes has one answer.
        let table: Vec<u8> = if matches!(self.mode, LIGHTNESS | GRADIENT) {
            Vec::new()
        } else {
            (0..=65_535u32).map(|v| op.apply((v >> 8) as u8, v as u8, Some((strength, self.soft)))).collect()
        };
        for row in 0..dab.h {
            let my = (y - self.offset.1 + row as i32).rem_euclid(self.h);
            let line = &self.mask[(my * self.w) as usize..((my + 1) * self.w) as usize];
            let mut mx = (x - self.offset.0).rem_euclid(self.w) as usize;
            for px in &mut dab.px[row * dab.w..(row + 1) * dab.w] {
                let m = line[mx];
                mx += 1;
                if mx == line.len() {
                    mx = 0;
                }
                match self.mode {
                    LIGHTNESS => *px = lightness_pixel([m[0], m[0], m[0], m[1]], *px, strength),
                    GRADIENT => {
                        let c = gradient(f64::from(m[0]) / 255.0);
                        let k = (strength * 255.0).round() / 255.0;
                        for i in 0..3 {
                            let (a, b) = (f64::from(px[i]), f64::from(c[i]));
                            px[i] = (a + (b - a) * k).round() as u8;
                        }
                    }
                    _ => px[3] = table[usize::from(m[0]) << 8 | usize::from(px[3])],
                }
            }
        }
    }
}
