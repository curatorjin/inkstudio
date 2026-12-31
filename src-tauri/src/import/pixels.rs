//! Pixels of other programs as the straight sRGB RGBA8 tiles of the document.

use super::damaged;
use crate::doc_wire::{RawTile, BYTES_32BIT, TILE_SIZE};
use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};
use rayon::prelude::*;
use std::collections::HashMap;
use std::sync::Arc;

/// Collects blocks of pixels into the tiles of one layer, cut to the canvas.
pub struct TileSink {
    width: i64,
    height: i64,
    tiles: HashMap<(i32, i32), Vec<u8>>,
}

impl TileSink {
    pub fn new(width: u32, height: u32) -> Self {
        Self { width: width.into(), height: height.into(), tiles: HashMap::new() }
    }

    /// Puts `w` × `h` straight RGBA pixels at (`x`, `y`) of the canvas.
    pub fn put(&mut self, x: i64, y: i64, w: usize, h: usize, rgba: &[u8]) {
        let size = TILE_SIZE as i64;
        let (x0, y0) = (x.max(0), y.max(0));
        let (x1, y1) = ((x + w as i64).min(self.width), (y + h as i64).min(self.height));
        if x0 >= x1 || y0 >= y1 || rgba.len() < w * h * 4 {
            return;
        }
        for ty in y0 / size..=(y1 - 1) / size {
            for tx in x0 / size..=(x1 - 1) / size {
                let (left, right) = (x0.max(tx * size), x1.min((tx + 1) * size));
                let (top, bottom) = (y0.max(ty * size), y1.min((ty + 1) * size));
                let len = (right - left) as usize * 4;
                let source = |line: i64| {
                    let from = ((line - y) as usize * w + (left - x) as usize) * 4;
                    &rgba[from..from + len]
                };
                let key = (tx as i32, ty as i32);
                let empty = || (top..bottom).all(|line| source(line).chunks_exact(4).all(|px| px[3] == 0));
                if !self.tiles.contains_key(&key) && empty() {
                    continue;
                }
                let tile = self.tiles.entry(key).or_insert_with(|| vec![0; BYTES_32BIT]);
                for line in top..bottom {
                    let to = ((line - ty * size) * size + (left - tx * size)) as usize * 4;
                    tile[to..to + len].copy_from_slice(source(line));
                }
            }
        }
    }

    pub fn finish(self) -> Vec<RawTile> {
        self.tiles.into_iter().map(|((tx, ty), rgba)| RawTile { tx, ty, rgba }).collect()
    }
}

/// Undoes the multiplication of the color with the opacity.
pub fn unpremultiply(rgba: &mut [u8]) {
    for px in rgba.chunks_exact_mut(4) {
        let a = u32::from(px[3]);
        if a != 0 && a != 255 {
            for c in &mut px[..3] {
                *c = ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
}

/// What the channels of a picture stand for. The alpha channel isn't counted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Model {
    Gray,
    Rgb,
    /// 0 is no ink.
    Cmyk,
    /// `L`, `a` and `b` over their whole range, a and b with 0 at 128/255 (257 · 128 of 65535).
    Lab,
    YCbCr,
    /// D50, 65535 is 1.
    Xyz,
}

impl Model {
    pub fn channels(self) -> usize {
        match self {
            Model::Gray => 1,
            Model::Rgb | Model::Lab | Model::Xyz | Model::YCbCr => 3,
            Model::Cmyk => 4,
        }
    }
}

type Transform = Arc<dyn moxcms::TransformExecutor<u16> + Send + Sync>;

/// Turns the colors of a file into sRGB.
#[derive(Clone)]
pub struct Colors {
    pub model: Model,
    transform: Option<Transform>,
}

impl Colors {
    /// `icc` is the profile inside the file. Without one, or with one that doesn't fit, the
    /// colors are taken as sRGB.
    pub fn new(model: Model, icc: Option<&[u8]>) -> Self {
        let transform = icc.and_then(|icc| transform_of(model, icc)).filter(|t| changes_colors(model, t.as_ref()));
        Self { model, transform }
    }

    /// Whether 8-bit RGB pixels can be taken as they are.
    pub fn is_srgb(&self) -> bool {
        self.model == Model::Rgb && self.transform.is_none()
    }

    /// Colors of a file that counts light, not brightness. The profile gives only the primaries.
    pub fn linear(model: Model, icc: Option<&[u8]>) -> Self {
        let given = icc.and_then(|icc| ColorProfile::new_from_slice(icc).ok());
        let line = Some(moxcms::ToneReprCurve::Lut(Vec::new()));
        let (mut profile, layout) = if model == Model::Gray {
            let gray = given.filter(|p| p.color_space == DataColorSpace::Gray);
            (gray.unwrap_or_else(|| ColorProfile::new_gray_with_gamma(1.0)), Layout::Gray)
        } else {
            let rgb = given.filter(|p| p.color_space == DataColorSpace::Rgb && p.red_trc.is_some());
            (rgb.unwrap_or_else(ColorProfile::new_srgb), Layout::Rgb)
        };
        if model == Model::Gray {
            profile.gray_trc = line;
        } else {
            profile.red_trc = line.clone();
            profile.green_trc = line.clone();
            profile.blue_trc = line;
        }
        profile.cicp = None;
        let transform =
            profile.create_transform_16bit(layout, &ColorProfile::new_srgb(), Layout::Rgb, TransformOptions::default());
        Self { model, transform: transform.ok().map(|t| t as Transform) }
    }

    /// `color` holds the channels of the model for each pixel, `alpha` one value.
    pub fn to_rgba8(&self, color: &[u16], alpha: &[u16]) -> Vec<u8> {
        const BLOCK: usize = 16 * 1024;
        let channels = self.model.channels();
        let mut out = vec![0u8; alpha.len() * 4];
        out.par_chunks_mut(BLOCK * 4)
            .zip(color.par_chunks(BLOCK * channels).zip(alpha.par_chunks(BLOCK)))
            .for_each(|(out, (color, alpha))| {
                let mut rgb = vec![0u16; alpha.len() * 3];
                if color.len() == alpha.len() * channels {
                    self.to_rgb16(color, &mut rgb);
                }
                for ((px, rgb), a) in out.chunks_exact_mut(4).zip(rgb.chunks_exact(3)).zip(alpha) {
                    if *a != 0 {
                        px[0] = to_8bit(rgb[0]);
                        px[1] = to_8bit(rgb[1]);
                        px[2] = to_8bit(rgb[2]);
                        px[3] = to_8bit(*a);
                    }
                }
            });
        out
    }

    pub fn color(&self, color: &[u16]) -> [u8; 3] {
        let rgba = self.to_rgba8(color, &[u16::MAX]);
        [rgba[0], rgba[1], rgba[2]]
    }

    /// Straight 8-bit RGBA with colors of the file, in place.
    pub fn convert_rgba8(&self, rgba: &mut Vec<u8>) {
        if self.is_srgb() || self.model != Model::Rgb {
            return;
        }
        let color: Vec<u16> = rgba.chunks_exact(4).flat_map(|px| [wide(px[0]), wide(px[1]), wide(px[2])]).collect();
        let alpha: Vec<u16> = rgba.chunks_exact(4).map(|px| wide(px[3])).collect();
        *rgba = self.to_rgba8(&color, &alpha);
    }

    fn to_rgb16(&self, color: &[u16], rgb: &mut [u16]) {
        if let Some(transform) = &self.transform {
            if transform.transform(color, rgb).is_ok() {
                return;
            }
        }
        let max = f32::from(u16::MAX);
        match self.model {
            Model::Rgb => rgb.copy_from_slice(color),
            Model::Gray => {
                for (out, v) in rgb.chunks_exact_mut(3).zip(color) {
                    out.fill(*v);
                }
            }
            Model::Cmyk => {
                for (out, ink) in rgb.chunks_exact_mut(3).zip(color.chunks_exact(4)) {
                    let light = |v: u16| (max - f32::from(v)) / max;
                    for (out, ink3) in out.iter_mut().zip(ink) {
                        *out = (light(*ink3) * light(ink[3]) * max) as u16;
                    }
                }
            }
            // BT.709 over the whole range
            Model::YCbCr => {
                for (out, px) in rgb.chunks_exact_mut(3).zip(color.chunks_exact(3)) {
                    let [y, cb, cr] = [px[0], px[1], px[2]].map(|v| f32::from(v) / max);
                    let (cb, cr) = (cb - 0.5, cr - 0.5);
                    out[0] = unit_to_16bit(y + 1.5748 * cr);
                    out[1] = unit_to_16bit(y - 0.1873 * cb - 0.4681 * cr);
                    out[2] = unit_to_16bit(y + 1.8556 * cb);
                }
            }
            Model::Lab => {
                for (out, lab) in rgb.chunks_exact_mut(3).zip(color.chunks_exact(3)) {
                    let ab = |v: u16| f32::from(v) / 257.0 - 128.0;
                    write_rgb(out, lab_to_xyz(f32::from(lab[0]) / max * 100.0, ab(lab[1]), ab(lab[2])));
                }
            }
            Model::Xyz => {
                for (out, xyz) in rgb.chunks_exact_mut(3).zip(color.chunks_exact(3)) {
                    write_rgb(out, [0, 1, 2].map(|i| f32::from(xyz[i]) / max));
                }
            }
        }
    }
}

fn transform_of(model: Model, icc: &[u8]) -> Option<Transform> {
    let profile = ColorProfile::new_from_slice(icc).ok()?;
    let (space, layout) = match model {
        Model::Gray => (DataColorSpace::Gray, Layout::Gray),
        Model::Rgb => (DataColorSpace::Rgb, Layout::Rgb),
        Model::Cmyk => (DataColorSpace::Cmyk, Layout::Rgba),
        Model::YCbCr => (DataColorSpace::YCbr, Layout::Rgb),
        Model::Lab | Model::Xyz => return None,
    };
    if profile.color_space != space {
        return None;
    }
    let options = TransformOptions::default();
    let made = profile.create_transform_16bit(layout, &ColorProfile::new_srgb(), Layout::Rgb, options);
    made.ok().map(|t| t as Transform)
}

/// The usual sRGB profiles of the programs differ a little from each other. Colors that would stay
/// the same in 8 bits aren't touched, so that nothing is rounded.
fn changes_colors(model: Model, transform: &dyn moxcms::TransformExecutor<u16>) -> bool {
    if matches!(model, Model::Cmyk | Model::YCbCr) {
        return true;
    }
    let levels = [0u16, 13, 51, 102, 128, 179, 230, 255].map(|v| v * 257);
    let colors: Vec<u16> = match model {
        Model::Gray => levels.to_vec(),
        _ => (0..512).flat_map(|i| [levels[i & 7], levels[i >> 3 & 7], levels[i >> 6]]).collect(),
    };
    let mut rgb = vec![0u16; colors.len() / model.channels() * 3];
    if transform.transform(&colors, &mut rgb).is_err() {
        return false;
    }
    let same = |a: u16, b: u16| a.abs_diff(b) <= 2 * 257;
    match model {
        Model::Gray => !rgb.chunks_exact(3).zip(&colors).all(|(rgb, v)| rgb.iter().all(|c| same(*c, *v))),
        _ => !rgb.iter().zip(&colors).all(|(a, b)| same(*a, *b)),
    }
}

/// Lab with a white of D50, as everywhere in ICC and Photoshop.
fn lab_to_xyz(l: f32, a: f32, b: f32) -> [f32; 3] {
    let fy = (l + 16.0) / 116.0;
    let f = |t: f32| if t > 6.0 / 29.0 { t * t * t } else { (t - 4.0 / 29.0) * 3.0 * (6.0f32 / 29.0).powi(2) };
    [0.96422 * f(fy + a / 500.0), f(fy), 0.82521 * f(fy - b / 200.0)]
}

/// XYZ of D50 to sRGB.
fn write_rgb(out: &mut [u16], [x, y, z]: [f32; 3]) {
    let light = [
        3.133_856 * x - 1.616_867 * y - 0.490_615 * z,
        -0.978_768 * x + 1.916_142 * y + 0.033_454 * z,
        0.071_945 * x - 0.228_991 * y + 1.405_243 * z,
    ];
    for (out, v) in out.iter_mut().zip(light) {
        let v = v.clamp(0.0, 1.0);
        let v = if v <= 0.003_130_8 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
        *out = (v * 65535.0).round() as u16;
    }
}

pub fn wide(v: u8) -> u16 {
    u16::from(v) * 257
}

pub fn to_8bit(v: u16) -> u8 {
    ((u32::from(v) + 128) / 257) as u8
}

pub fn unit_to_16bit(v: f32) -> u16 {
    // NaN becomes 0
    (v.clamp(0.0, 1.0) * 65535.0 + 0.5) as u16
}

pub fn half_to_f32(bits: u16) -> f32 {
    let sign = if bits & 0x8000 != 0 { -1.0 } else { 1.0 };
    let (exponent, fraction) = (i32::from(bits >> 10 & 31), f32::from(bits & 1023));
    sign * match exponent {
        0 => fraction * 2f32.powi(-24),
        31 if fraction == 0.0 => f32::INFINITY,
        31 => f32::NAN,
        _ => (1.0 + fraction / 1024.0) * 2f32.powi(exponent - 15),
    }
}

/// PackBits of TIFF, SAI and Photoshop: exactly `len` bytes, or an error.
pub fn unpack_bits(src: &[u8], len: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(len);
    let mut at = 0;
    while out.len() < len {
        let code = *src.get(at).ok_or_else(damaged)? as usize;
        at += 1;
        match code {
            0..=127 => {
                out.extend_from_slice(src.get(at..at + code + 1).ok_or_else(damaged)?);
                at += code + 1;
            }
            128 => {}
            _ => {
                let value = *src.get(at).ok_or_else(damaged)?;
                out.resize(out.len() + 257 - code, value);
                at += 1;
            }
        }
    }
    if out.len() != len {
        return Err(damaged());
    }
    Ok(out)
}

/// The LZF compression of Krita's tiles.
pub fn unpack_lzf(src: &[u8], len: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(len);
    let mut at = 0;
    let next = |at: &mut usize| -> Result<usize, String> {
        *at += 1;
        src.get(*at - 1).map(|v| usize::from(*v)).ok_or_else(damaged)
    };
    while at < src.len() {
        let code = next(&mut at)?;
        if code < 32 {
            out.extend_from_slice(src.get(at..at + code + 1).ok_or_else(damaged)?);
            at += code + 1;
        } else {
            let mut count = code >> 5;
            if count == 7 {
                count += next(&mut at)?;
            }
            let back = ((code & 31) << 8) + next(&mut at)? + 1;
            copy_back(&mut out, back, count + 2)?;
        }
        if out.len() > len {
            return Err(damaged());
        }
    }
    (out.len() == len).then_some(out).ok_or_else(damaged)
}

/// Repeats `count` bytes that lie `back` bytes behind the end, which may overlap.
pub fn copy_back(out: &mut Vec<u8>, back: usize, count: usize) -> Result<(), String> {
    let from = out.len().checked_sub(back).filter(|_| back > 0).ok_or_else(damaged)?;
    for i in from..from + count {
        out.push(out[i]);
    }
    Ok(())
}

/// LZO1X, the compression of older Procreate files.
pub fn unpack_lzo(src: &[u8], max: usize) -> Result<Vec<u8>, String> {
    let mut out: Vec<u8> = Vec::with_capacity(max);
    let mut at = 0usize;
    let byte = |at: &mut usize| -> Result<usize, String> {
        *at += 1;
        src.get(*at - 1).map(|v| usize::from(*v)).ok_or_else(damaged)
    };
    // A length that doesn't fit into its bits goes on in the following bytes.
    let long = |at: &mut usize, bits: usize, base: usize| -> Result<usize, String> {
        if bits != 0 {
            return Ok(bits);
        }
        let mut len = base;
        loop {
            match byte(at)? {
                0 => len += 255,
                last => return Ok(len + last),
            }
            if len > max {
                return Err(damaged());
            }
        }
    };
    let literals = |at: &mut usize, out: &mut Vec<u8>, len: usize| -> Result<(), String> {
        out.extend_from_slice(src.get(*at..*at + len).ok_or_else(damaged)?);
        *at += len;
        Ok(())
    };
    // How many literals came last: 0 to 3 after a match, 4 for a long run.
    let mut state = 0usize;
    if src.first().is_some_and(|b| *b > 17) {
        let len = byte(&mut at)? - 17;
        literals(&mut at, &mut out, len)?;
        state = len.min(4);
    }
    loop {
        let code = byte(&mut at)?;
        let (back, count, tail);
        if code < 16 {
            if state == 0 {
                let len = long(&mut at, code, 15)? + 3;
                literals(&mut at, &mut out, len)?;
                state = 4;
                if out.len() > max {
                    return Err(damaged());
                }
                continue;
            }
            let high = byte(&mut at)?;
            tail = code & 3;
            if state == 4 {
                (back, count) = ((high << 2) + (code >> 2) + 2049, 3);
            } else {
                (back, count) = ((high << 2) + (code >> 2) + 1, 2);
            }
        } else if code < 32 {
            let len = long(&mut at, code & 7, 7)? + 2;
            let low = byte(&mut at)? | byte(&mut at)? << 8;
            let distance = ((code & 8) << 11) + (low >> 2);
            if distance == 0 {
                return Ok(out);
            }
            (back, count, tail) = (distance + 16384, len, low & 3);
        } else if code < 64 {
            let len = long(&mut at, code & 31, 31)? + 2;
            let low = byte(&mut at)? | byte(&mut at)? << 8;
            (back, count, tail) = ((low >> 2) + 1, len, low & 3);
        } else {
            let high = byte(&mut at)?;
            (back, count, tail) = ((high << 3) + (code >> 2 & 7) + 1, (code >> 5) + 1, code & 3);
        }
        copy_back(&mut out, back, count)?;
        literals(&mut at, &mut out, tail)?;
        state = tail;
        if out.len() > max {
            return Err(damaged());
        }
    }
}
