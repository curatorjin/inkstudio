//! Stamps onto pixels, and stroke pixels into what the layer gets.

use super::dab::{Dab, Tune};
use super::image::Gray;
use super::spec::ProcreateBrushSpec;
use std::sync::Arc;

/// Straight pictures of one brush.
#[derive(Clone)]
pub struct Pictures {
    pub shape: Arc<Gray>,
    pub grain: Option<Arc<Gray>>,
}

/// Alpha of a stroke pixel and the highest cap it has met.
pub type Px = [f32; 2];

fn grain_mode(mode: &str, s: f32, g: f32) -> f32 {
    match mode {
        "darken" => s.min(g),
        "lighten" => s.max(g),
        "colorBurn" => if g <= 0.0 { 0.0 } else { 1.0 - ((1.0 - s) / g).min(1.0) },
        "linearBurn" => (s + g - 1.0).max(0.0),
        "colorDodge" => if g >= 1.0 { 1.0 } else { (s / (1.0 - g)).min(1.0) },
        "overlay" => if s < 0.5 { 2.0 * s * g } else { 1.0 - 2.0 * (1.0 - s) * (1.0 - g) },
        "hardMix" => if s + g >= 1.0 { 1.0 } else { 0.0 },
        "difference" => (s - g).abs(),
        "subtract" => (s - g).max(0.0),
        "divide" => if g <= 0.0 { 1.0 } else { (s / g).min(1.0) },
        _ => s * g,
    }
}

/// Tip or stroke `s` with grain `g` in it.
fn with_grain(mode: &str, s: f32, g: f32, depth: f32) -> f32 {
    match mode {
        // The grain is a relief: thin paint does not reach over it.
        "height" => (s - depth * (1.0 - g)).max(0.0),
        "linearHeight" => (s * (1.0 + depth) - depth * (1.0 - g)).clamp(0.0, 1.0),
        _ => s + (grain_mode(mode, s, g) - s) * depth,
    }
}

/// How the second brush cuts or adds to the first.
fn dual_mode(mode: &str, a: f32, b: f32) -> f32 {
    match mode {
        "normal" => a + b - a * b,
        "screen" | "add" => 1.0 - (1.0 - a) * (1.0 - b),
        "exclusion" => a + b - 2.0 * a * b,
        "softLight" => (1.0 - 2.0 * b) * a * a + 2.0 * b * a,
        "hardLight" => grain_mode("overlay", b, a),
        "linearLight" => (a + 2.0 * b - 1.0).clamp(0.0, 1.0),
        "vividLight" => if b < 0.5 { grain_mode("colorBurn", a, 2.0 * b) } else { grain_mode("colorDodge", a, 2.0 * b - 1.0) },
        "pinLight" => if b < 0.5 { a.min(2.0 * b) } else { a.max(2.0 * b - 1.0) },
        _ => grain_mode(mode, a, b),
    }
}

/// Paints one brush of a stroke.
pub struct Painter<'a> {
    pub spec: &'a ProcreateBrushSpec,
    pub pics: &'a Pictures,
    pub tune: &'a Tune,
    /// Procreate counts up from the bottom of the canvas.
    pub doc_h: f32,
}

impl Painter<'_> {
    fn adjust(&self, g: f32) -> f32 {
        let Some(s) = &self.spec.grain else { return 1.0 };
        let k = if s.contrast >= 0.0 { 1.0 / (1.0 - s.contrast.min(0.98)) } else { 1.0 + s.contrast };
        let g = if s.contrast == 0.0 { g } else { (g - 0.5) * k + 0.5 };
        (g + s.brightness).clamp(0.0, 1.0)
    }

    /// Source pixels of the grain under one canvas pixel.
    fn grain_step(&self, zoom: f32) -> f32 {
        let scale = self.spec.grain.as_ref().map_or(1.0, |g| g.scale);
        self.tune.unit / (scale * zoom).max(0.002)
    }

    fn grain(&self, x: f32, y: f32, step: f32) -> f32 {
        let (Some(img), Some(s)) = (&self.pics.grain, &self.spec.grain) else { return 1.0 };
        let (u, v) = (x * step / img.w as f32, y * step / img.h as f32);
        self.adjust(img.sample(u, v, step, true, s.nearest))
    }

    /// Bounds of a stamp in canvas pixels.
    pub fn bounds(d: &Dab) -> (f32, f32, f32, f32) {
        let (rx, ry) = (d.size * d.rx.abs() / 2.0, d.size * d.ry.abs() / 2.0);
        let ex = (d.cos * rx).abs() + (d.sin * ry).abs() + 1.0;
        let ey = (d.sin * rx).abs() + (d.cos * ry).abs() + 1.0;
        (d.x - ex, d.y - ey, d.x + ex, d.y + ey)
    }

    /// Adds stamp `d` to a `side × side` tile whose corner is at `(ox, oy)`. `rgb` is only there
    /// for strokes of more than one color.
    pub fn stamp(&self, d: &Dab, ox: i32, oy: i32, side: i32, tile: &mut [Px], mut rgb: Option<&mut [[f32; 3]]>) {
        let (x0, y0, x1, y1) = Self::bounds(d);
        let (x0, x1) = ((x0.floor() as i32).max(ox), (x1.ceil() as i32).min(ox + side));
        let (y0, y1) = ((y0.floor() as i32).max(oy), (y1.ceil() as i32).min(oy + side));
        if d.flow <= 0.0 || d.cap <= 0.0 {
            return;
        }
        let img = &*self.pics.shape;
        let (ix, iy) = (1.0 / (d.size * d.rx), 1.0 / (d.size * d.ry));
        // Blur picks a smaller copy of the tip.
        let step = img.w.max(img.h) as f32 / d.size * (1.0 + 16.0 * d.blur);
        let moving = self.spec.grain.as_ref().filter(|g| !g.texturized && self.pics.grain.is_some());
        let gstep = self.grain_step(d.grain_zoom);
        let (gc, gs) = (d.grain_turn.cos(), d.grain_turn.sin());
        let light = self.spec.rendering == "lightGlaze";
        for y in y0..y1 {
            for x in x0..x1 {
                let (px, py) = (x as f32 + 0.5 - d.x, y as f32 + 0.5 - d.y);
                let u = (px * d.cos + py * d.sin) * ix + 0.5;
                let v = (py * d.cos - px * d.sin) * iy + 0.5;
                if !(-0.1..1.1).contains(&u) || !(-0.1..1.1).contains(&v) {
                    continue;
                }
                let mut s = img.sample(u, v, step, false, self.spec.shape.nearest);
                if s <= 0.0 {
                    continue;
                }
                if d.shade != [0.0; 2] {
                    let side = (px * d.shade[0] + py * d.shade[1]) / d.size;
                    s *= (1.0 - d.shade[0].hypot(d.shade[1]) / 2.0 - side).clamp(0.0, 1.0);
                }
                if d.bleed > 0.0 {
                    s = s.powf(1.0 - 0.8 * d.bleed);
                }
                if let Some(g) = moving {
                    let (cx, cy) = (x as f32 + 0.5, y as f32 + 0.5 - self.doc_h);
                    let (gx, gy) = if d.grain_turn == 0.0 {
                        (cx, cy)
                    } else {
                        (d.x + px * gc + py * gs, d.y - self.doc_h + py * gc - px * gs)
                    };
                    let t = self.grain(gx + d.grain_offset[0], gy + d.grain_offset[1], gstep);
                    s = with_grain(&g.mode, s, t, d.depth);
                }
                let s = (s * d.flow).clamp(0.0, 1.0);
                let s = if d.times == 1.0 { s } else { 1.0 - (1.0 - s).powf(d.times) };
                let i = ((y - oy) * side + x - ox) as usize;
                let p = &mut tile[i];
                let was = p[0];
                if s > 0.0 {
                    p[1] = p[1].max(d.cap);
                }
                p[0] = if light {
                    // Light Glaze never gets denser than its densest stamp.
                    was + (s * d.cap - was).max(0.0) * d.glaze.clamp(0.0, 1.0)
                } else {
                    (was + s * (p[1] - was).max(0.0)).min(1.0)
                };
                if let Some(c) = rgb.as_deref_mut() {
                    // Color moves on even where alpha is full.
                    let keep = was * (1.0 - s * d.cap) / p[0].max(1e-6);
                    let new = 1.0 - keep.clamp(0.0, 1.0);
                    for k in 0..3 {
                        c[i][k] += (d.color[k] - c[i][k]) * new;
                    }
                }
            }
        }
    }

    /// Alpha of the stroke at a canvas pixel once all stamps are in.
    pub fn finish(&self, a: f32, x: i32, y: i32) -> f32 {
        let mut a = a;
        if a <= 0.0 {
            return 0.0;
        }
        if let Some(g) = self.spec.grain.as_ref().filter(|g| g.texturized && self.pics.grain.is_some()) {
            let t = self.grain(x as f32 + 0.5, y as f32 + 0.5 - self.doc_h, self.grain_step(1.0));
            a = with_grain(&g.mode, a, t, g.depth);
        }
        if self.spec.wet_edges > 0.0 {
            // Paint gathers where the stroke thins out.
            a *= 1.0 - self.spec.wet_edges * 0.6 * a * a;
        }
        a
    }

    /// Both brushes of a pair together.
    pub fn join(mode: &str, a: f32, b: f32) -> f32 {
        dual_mode(mode, a, b).clamp(0.0, 1.0)
    }

    pub fn threshold(&self, a: f32) -> f32 {
        let t = self.spec.alpha_threshold;
        if t < 0.0 { a } else if a > t { 1.0 } else { 0.0 }
    }
}
