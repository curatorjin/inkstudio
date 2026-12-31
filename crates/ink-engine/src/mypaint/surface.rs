//! The canvas side of libmypaint (`mypaint-tiled-surface.c`, `brushmodes.c`): dabs on tiles of
//! 15-bit premultiplied pixels, and the color under the brush.

use super::color::{from_spectrum, mix_spectra, to_spectrum};
use crate::krita::smudge::LayerReader;
use crate::tiles::{TileCoord, TILE_SIZE};
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

pub const TS: i32 = TILE_SIZE as i32;
pub const TPX: usize = TILE_SIZE as usize * TILE_SIZE as usize;
const ONE: u32 = 1 << 15;
const ONE_F: f32 = ONE as f32;
/// Dabs kept before they go onto the tiles.
const BATCH: usize = 1024;

pub type Px = [u16; 4];

#[derive(Clone, Copy, Debug)]
pub struct Dab {
    pub x: f32,
    pub y: f32,
    pub radius: f32,
    pub color: [f32; 3],
    /// Alpha the canvas moves toward: 1 paints, 0 erases.
    pub alpha: f32,
    pub opaque: f32,
    pub hardness: f32,
    pub softness: f32,
    pub ratio: f32,
    /// Degrees
    pub angle: f32,
    pub lock_alpha: f32,
    pub colorize: f32,
    pub posterize: f32,
    pub posterize_num: f32,
    pub paint: f32,
}

/// Shape of a dab: how strong it is in a pixel.
struct Shape {
    x: f32,
    y: f32,
    radius: f32,
    hardness: f32,
    ratio: f32,
    sn: f32,
    cs: f32,
    inner: (f32, f32),
    outer: (f32, f32),
}

impl Shape {
    fn new(x: f32, y: f32, radius: f32, hardness: f32, softness: f32, ratio: f32, angle: f32) -> Self {
        let k = 1.0 - softness;
        let (sn, cs) = angle.to_radians().sin_cos();
        let steep = hardness / (1.0 - hardness) * k;
        Self {
            x,
            y,
            radius,
            hardness,
            ratio: ratio.max(1.0),
            sn,
            cs,
            inner: (k, -(1.0 / hardness - 1.0) * k),
            outer: (steep, -steep),
        }
    }

    fn sample(&self, x: f32, y: f32) -> f32 {
        let yr = (y * self.cs - x * self.sn) * self.ratio;
        let xr = y * self.sn + x * self.cs;
        yr * yr + xr * xr
    }

    /// Squared distance from the middle, 1 at the edge.
    fn distance(&self, px: i32, py: i32) -> f32 {
        let per = 1.0 / (self.radius * self.radius);
        let (right, bottom) = (self.x - px as f32, self.y - py as f32);
        let (cx, cy) = (right - 0.5, bottom - 0.5);
        if self.radius >= 3.0 {
            return self.sample(-cx, -cy) * per;
        }
        // Small dabs: from how much of the pixel is covered.
        let (left, top) = (right - 1.0, bottom - 1.0);
        let (mut nx, mut ny, mut near) = (0.0, 0.0, 0.0);
        if !(left < 0.0 && right > 0.0 && top < 0.0 && bottom > 0.0) {
            let t = cx * self.cs + cy * self.sn;
            nx = (self.cs * t).clamp(left, right);
            ny = (self.sn * t).clamp(top, bottom);
            near = self.sample(nx, ny) * per;
        }
        if near > 1.0 {
            return near;
        }
        // Which side of the dab's long axis the pixel is on; the far point lies away from it.
        let (vx, vy) = (self.cs, -self.sn);
        let side = (cx - vx) * -vy - vx * (cy - vy);
        let reach = (1.0 / std::f32::consts::PI).sqrt() * if side < 0.0 { 1.0 } else { -1.0 };
        let far = self.sample(nx - self.sn * reach, ny + self.cs * reach);
        let start = (self.radius - 1.0).max(0.0);
        if far < start * start / self.ratio {
            return (far * per + near) * 0.5;
        }
        1.0 - (1.0 - near) / (1.0 + far * per - near)
    }

    fn mask(&self, px: i32, py: i32) -> u32 {
        let d = self.distance(px, py);
        if d > 1.0 {
            return 0;
        }
        let (offset, slope) = if d <= self.hardness { self.inner } else { self.outer };
        ((offset + d * slope) * ONE_F).max(0.0) as u32
    }

    /// First and last pixel: x0, y0, x1, y1.
    fn bounds(&self) -> [i32; 4] {
        let r = self.radius + 1.0;
        [self.x - r, self.y - r, self.x + r, self.y + r].map(|v| v.floor() as i32)
    }
}

fn scaled(c: [f32; 3]) -> [u32; 3] {
    c.map(|v| (v * ONE_F) as u32)
}

fn lerp(p: &mut Px, a: u32, b: u32, color: [u32; 3]) {
    for (v, c) in p.iter_mut().zip(color) {
        *v = ((a * c + b * u32::from(*v)) / ONE) as u16;
    }
}

const LUMA: [f32; 3] = [0.2126, 0.7152, 0.0722];

/// `color` with the brightness of `under`.
fn with_luma(color: [u32; 3], under: [u32; 3]) -> [u32; 3] {
    let luma = |c: [i32; 3]| c.iter().zip(LUMA).map(|(v, k)| *v as f32 * k).sum::<f32>() as i32;
    let one = ONE as i32;
    let color = color.map(|v| v as i32);
    let diff = luma(under.map(|v| v as i32)) - luma(color);
    let mut c = color.map(|v| v + diff);
    let l = luma(c);
    let (min, max) = (c[0].min(c[1]).min(c[2]), c[0].max(c[1]).max(c[2]));
    if min < 0 {
        c = c.map(|v| l + (v - l) * l / (l - min).max(1));
    }
    if max > one {
        c = c.map(|v| l + ((i64::from(v - l) * i64::from(one - l)) / i64::from((max - l).max(1))) as i32);
    }
    c.map(|v| v.clamp(0, one) as u32)
}

/// Pigment is mixed less where the canvas is nearly transparent.
fn spectral_share(x: f32) -> f32 {
    let b = x * 8.0 - 3.0;
    (0.5 + b / (1.0 + b.abs() * 1.65)).clamp(0.0, 1.0)
}

/// Everything about a dab that stays the same for all its pixels.
struct Ink {
    color: [u32; 3],
    spectrum: [f32; 10],
    alpha: u32,
    normal: u32,
    normal_paint: u32,
    lock: u32,
    lock_paint: u32,
    colorize: u32,
    posterize: u32,
    levels: f32,
}

impl Ink {
    fn new(d: &Dab) -> Self {
        let color = d.color.map(|v| v.clamp(0.0, 1.0));
        let amount = |v: f32| (v * d.opaque * ONE_F) as u32;
        let normal = (1.0 - d.lock_alpha) * (1.0 - d.colorize) * (1.0 - d.posterize);
        let lock = if d.alpha == 0.0 { 0.0 } else { d.lock_alpha * (1.0 - d.colorize) * (1.0 - d.posterize) };
        // Mixing pigment with very little paint only gives rounding errors.
        let paint = |v: f32, least: u32| if v > 0.0 && d.paint > 0.0 { amount(v * d.paint).max(least) } else { 0 };
        Self {
            color: scaled(color),
            spectrum: to_spectrum(color),
            alpha: (d.alpha * ONE_F) as u32,
            normal: amount(normal * (1.0 - d.paint)),
            normal_paint: paint(normal, if d.alpha == 1.0 { 150 } else { 0 }),
            lock: amount(lock * (1.0 - d.paint)),
            lock_paint: paint(lock, 150),
            colorize: amount(d.colorize),
            posterize: amount(d.posterize),
            levels: (d.posterize_num * 100.0).round().clamp(1.0, 128.0),
        }
    }

    fn mixed(&self, p: Px, share: f32) -> [f32; 3] {
        let a = f32::from(p[3]);
        let under = to_spectrum([0, 1, 2].map(|i| f32::from(p[i]) / a));
        from_spectrum(&mix_spectra(&self.spectrum, &under, share))
    }

    fn apply(&self, p: &mut Px, m: u32) {
        if self.normal > 0 {
            let a = m * self.normal / ONE;
            let b = ONE - a;
            let a = a * self.alpha / ONE;
            p[3] = (a + b * u32::from(p[3]) / ONE) as u16;
            lerp(p, a, b, self.color);
        }
        if self.lock > 0 {
            let a = m * self.lock / ONE;
            lerp(p, a * u32::from(p[3]) / ONE, ONE - a, self.color);
        }
        if self.normal_paint > 0 {
            self.paint(p, m * self.normal_paint / ONE);
        }
        if self.lock_paint > 0 && p[3] > 0 {
            let a = m * self.lock_paint / ONE;
            let (b, under) = (ONE - a, u32::from(p[3]));
            let a = a * under / ONE;
            let c = self.mixed(*p, a as f32 / (a + b * under / ONE).max(1) as f32);
            for i in 0..3 {
                p[i] = (c[i] * under as f32 + 0.5) as u16;
            }
        }
        if self.colorize > 0 {
            let under = u32::from(p[3]);
            let straight = if under == 0 { [0; 3] } else { [0, 1, 2].map(|i| ONE * u32::from(p[i]) / under) };
            let a = m * self.colorize / ONE;
            lerp(p, a, ONE - a, with_luma(self.color, straight).map(|v| v * under / ONE));
        }
        if self.posterize > 0 {
            let a = m * self.posterize / ONE;
            let c = [0, 1, 2].map(|i| {
                (ONE_F * (f32::from(p[i]) / ONE_F * self.levels).round() / self.levels) as u32
            });
            lerp(p, a, ONE - a, c);
        }
    }

    fn paint(&self, p: &mut Px, a: u32) {
        let (b, under) = (ONE - a, u32::from(p[3]));
        let added = a * self.alpha / ONE;
        let out = added + b * under / ONE;
        let whole = self.alpha == ONE;
        let spectral = if under == 0 {
            0.0
        } else if whole {
            1.0
        } else {
            spectral_share(under as f32 / ONE_F)
        };
        let mut rgb = [0, 1, 2].map(|i| ((added * self.color[i] + b * u32::from(p[i])) / ONE) as f32);
        if spectral > 0.0 {
            let share = a as f32 / (a + b * under / ONE).max(1) as f32 * (self.alpha as f32 / ONE_F);
            let c = self.mixed(*p, share);
            for i in 0..3 {
                rgb[i] = (1.0 - spectral) * rgb[i] + spectral * c[i] * out as f32 + if whole { 0.5 } else { 0.0 };
            }
        }
        for i in 0..3 {
            p[i] = rgb[i] as u16;
        }
        p[3] = out as u16;
    }
}

pub struct Surface {
    pub doc: (i32, i32),
    /// MyPaint 2 mixes its pigments in linear light.
    linear: bool,
    pub tiles: HashMap<TileCoord, Vec<Px>>,
    /// Pixels before the stroke
    pub base: HashMap<TileCoord, Option<Arc<Vec<u8>>>>,
    pub selection: HashMap<TileCoord, Arc<Vec<u8>>>,
    queue: Vec<Dab>,
    pub reached: HashSet<TileCoord>,
    pub bounds: Option<(f32, f32, f32, f32)>,
    pub dab_count: u64,
}

fn to_light(linear: bool) -> [f32; 256] {
    std::array::from_fn(|i| {
        let v = i as f32 / 255.0;
        if linear { v.powf(2.2) } else { v }
    })
}

pub fn decode(px: Option<&[u8]>, linear: bool) -> Vec<Px> {
    let Some(px) = px else { return vec![[0; 4]; TPX] };
    let light = to_light(linear);
    px.chunks_exact(4)
        .map(|p| {
            let a = f32::from(p[3]) / 255.0;
            let c = |i: usize| (light[p[i] as usize] * a * ONE_F + 0.5) as u16;
            [c(0), c(1), c(2), (a * ONE_F + 0.5) as u16]
        })
        .collect()
}

impl Surface {
    pub fn new(doc: (i32, i32), linear: bool) -> Self {
        Self {
            doc,
            linear,
            tiles: HashMap::new(),
            base: HashMap::new(),
            selection: HashMap::new(),
            queue: Vec::new(),
            reached: HashSet::new(),
            bounds: None,
            dab_count: 0,
        }
    }

    pub fn is_linear(&self) -> bool {
        self.linear
    }

    pub fn clear(&mut self) {
        self.tiles.clear();
        self.queue.clear();
    }

    fn load(&mut self, c: TileCoord, layer: LayerReader) {
        if !self.tiles.contains_key(&c) {
            let base = self.base.entry(c).or_insert_with(|| layer(c).map(Arc::new));
            self.tiles.insert(c, decode(base.as_ref().map(|v| v.as_slice()), self.linear));
        }
    }

    /// Returns `false` when the dab leaves nothing.
    pub fn draw(&mut self, mut d: Dab, layer: LayerReader) -> bool {
        for v in [
            &mut d.opaque,
            &mut d.hardness,
            &mut d.softness,
            &mut d.lock_alpha,
            &mut d.colorize,
            &mut d.posterize,
            &mut d.paint,
            &mut d.alpha,
        ] {
            *v = v.clamp(0.0, 1.0);
        }
        let ok = d.x.is_finite() && d.y.is_finite() && d.radius >= 0.1;
        if !ok || d.hardness == 0.0 || d.softness == 1.0 || !(d.opaque > 0.0) {
            return false;
        }
        self.dab_count += 1;
        let r = d.radius + 1.0;
        let b = (d.x - r, d.y - r, d.x + r, d.y + r);
        self.bounds = Some(self.bounds.map_or(b, |p| (p.0.min(b.0), p.1.min(b.1), p.2.max(b.2), p.3.max(b.3))));
        self.queue.push(d);
        if self.queue.len() >= BATCH {
            self.flush(layer);
        }
        true
    }

    /// Puts the waiting dabs onto the tiles.
    pub fn flush(&mut self, layer: LayerReader) {
        let dabs: Vec<(Shape, Ink)> = std::mem::take(&mut self.queue)
            .iter()
            .map(|d| (Shape::new(d.x, d.y, d.radius, d.hardness, d.softness, d.ratio, d.angle), Ink::new(d)))
            .collect();
        let mut lists: HashMap<TileCoord, Vec<usize>> = HashMap::new();
        for (i, (shape, _)) in dabs.iter().enumerate() {
            let [x0, y0, x1, y1] = shape.bounds();
            let (x0, y0, x1, y1) = (x0.max(0), y0.max(0), x1.min(self.doc.0 - 1), y1.min(self.doc.1 - 1));
            if x0 > x1 || y0 > y1 {
                continue;
            }
            for ty in y0 / TS..=y1 / TS {
                for tx in x0 / TS..=x1 / TS {
                    lists.entry(TileCoord::new(tx, ty)).or_default().push(i);
                }
            }
        }
        for c in lists.keys() {
            self.load(*c, layer);
            self.reached.insert(*c);
        }
        let doc = self.doc;
        let work: Vec<_> = lists
            .into_iter()
            .filter_map(|(c, list)| Some((c, self.tiles.remove(&c)?, self.selection.get(&c).cloned(), list)))
            .collect();
        let done: Vec<_> = work
            .into_par_iter()
            .map(|(c, mut tile, sel, list)| {
                let (ox, oy) = (c.tx * TS, c.ty * TS);
                for i in list {
                    let (shape, ink) = &dabs[i];
                    let [x0, y0, x1, y1] = shape.bounds();
                    for y in y0.max(oy)..=y1.min(oy + TS - 1).min(doc.1 - 1) {
                        for x in x0.max(ox)..=x1.min(ox + TS - 1).min(doc.0 - 1) {
                            let at = ((y - oy) * TS + x - ox) as usize;
                            let mut m = shape.mask(x, y);
                            if let Some(s) = &sel {
                                m = m * u32::from(s[at]) / 255;
                            }
                            if m > 0 {
                                ink.apply(&mut tile[at], m);
                            }
                        }
                    }
                }
                (c, tile)
            })
            .collect();
        self.tiles.extend(done);
    }

    /// Average straight color and alpha under the brush. `paint` below 0 is the plain average.
    pub fn color_at(&mut self, x: f32, y: f32, radius: f32, paint: f32, random: &mut dyn FnMut() -> f32, layer: LayerReader) -> [f32; 4] {
        self.flush(layer);
        let radius = radius.max(1.0);
        let shape = Shape::new(x, y, radius, 0.5, 0.5, 1.0, 0.0);
        let [x0, y0, x1, y1] = shape.bounds();
        for ty in y0.max(0) / TS..=y1.min(self.doc.1 - 1).div_euclid(TS) {
            for tx in x0.max(0) / TS..=x1.min(self.doc.0 - 1).div_euclid(TS) {
                self.load(TileCoord::new(tx, ty), layer);
            }
        }
        let read = |x: i32, y: i32| -> Px {
            if x < 0 || y < 0 || x >= self.doc.0 || y >= self.doc.1 {
                return [0; 4];
            }
            let tile = self.tiles.get(&TileCoord::new(x / TS, y / TS));
            tile.map_or([0; 4], |t| t[((y % TS) * TS + x % TS) as usize])
        };
        let (mut weight, mut alpha, mut rgb) = (0.0f64, 0.0f64, [0.0f64; 3]);
        if paint < 0.0 {
            for y in y0..=y1 {
                for x in x0..=x1 {
                    let m = f64::from(shape.mask(x, y));
                    let p = read(x, y);
                    weight += m;
                    alpha += m * f64::from(p[3]);
                    for i in 0..3 {
                        rgb[i] += m * f64::from(p[i]);
                    }
                }
            }
            if alpha <= 0.0 {
                return [0.0, 1.0, 0.0, 0.0];
            }
            let c = rgb.map(|v| (v / alpha).clamp(0.0, 1.0) as f32);
            return [c[0], c[1], c[2], (alpha / weight / f64::from(ONE)).clamp(0.0, 1.0) as f32];
        }
        // Every n-th pixel and a few random ones, as many as the radius asks for.
        let interval = if radius <= 2.0 { 1 } else { (radius * 7.0) as u32 };
        let rate = 1.0 / (7.0 * radius);
        let (mut counter, mut plain, mut spectrum) = (0, [0.0f32; 3], to_spectrum([0.0; 3]));
        for y in y0..=y1 {
            for x in x0..=x1 {
                let m = shape.mask(x, y);
                if m == 0 {
                    continue;
                }
                if counter == 0 || random() < rate {
                    let p = read(x, y);
                    let m = f64::from(m) / f64::from(ONE);
                    let a = m * f64::from(p[3]) / f64::from(ONE);
                    weight += m;
                    alpha += a;
                    if p[3] > 0 {
                        let share = (a / alpha) as f32;
                        let c = [0, 1, 2].map(|i| f32::from(p[i]) / f32::from(p[3]));
                        if paint > 0.0 {
                            spectrum = mix_spectra(&to_spectrum(c), &spectrum, share);
                        }
                        for i in 0..3 {
                            plain[i] = c[i] * share + plain[i] * (1.0 - share);
                        }
                    }
                }
                counter = (counter + 1) % interval;
            }
        }
        if alpha <= 0.0 {
            return [0.0, 1.0, 0.0, 0.0];
        }
        let s = if paint > 0.0 { from_spectrum(&spectrum) } else { [0.0; 3] };
        let c = [0, 1, 2].map(|i| (s[i] * paint + plain[i] * (1.0 - paint)).clamp(0.0, 1.0));
        [c[0], c[1], c[2], (alpha / weight).clamp(0.0, 1.0) as f32]
    }
}
