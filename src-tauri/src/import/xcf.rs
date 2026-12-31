//! GIMP documents, from version 1 of the format to that of GIMP 3.

use super::kra::color_label;
use super::pixels::{half_to_f32, unit_to_16bit, wide, Colors, Model, TileSink};
use super::reader::Reader;
use super::tree::{self, set_blend, Blend, Node};
use super::{canvas_mask, check_canvas, damaged, document, new_layer, Imported, Notes, TextInfo};
use crate::doc_wire::RawMask;
use rayon::prelude::*;
use std::io::Read;

const TILE: usize = 64;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Sample {
    U8,
    U16,
    U32,
    Half,
    Float,
    Double,
}

impl Sample {
    fn size(self) -> usize {
        match self {
            Sample::U8 => 1,
            Sample::U16 | Sample::Half => 2,
            Sample::U32 | Sample::Float => 4,
            Sample::Double => 8,
        }
    }
}

struct Xcf<'a> {
    bytes: &'a [u8],
    version: u32,
    width: u32,
    height: u32,
    compression: u8,
    sample: Sample,
    linear: bool,
    palette: Vec<u8>,
    rgb: Colors,
    gray: Colors,
    notes: Notes,
}

#[derive(Default)]
struct Props {
    opacity: Option<f32>,
    mode: Option<u32>,
    composite: i32,
    hidden: bool,
    lock_alpha: bool,
    lock_content: bool,
    apply_mask: bool,
    offset: (i32, i32),
    group: bool,
    collapsed: bool,
    floating: bool,
    path: Vec<u32>,
    color: u32,
    text: Option<String>,
}

pub fn parse(bytes: &[u8]) -> Result<Imported, String> {
    let mut r = Reader::at(bytes, 9)?;
    let version = match r.take(5)? {
        b"file\0" => 0,
        v => std::str::from_utf8(&v[1..4]).ok().and_then(|v| v.parse().ok()).ok_or_else(damaged)?,
    };
    let (width, height) = (r.u32_be()?, r.u32_be()?);
    check_canvas(width, height)?;
    let base = r.u32_be()?;
    let precision = if version >= 4 { r.u32_be()? } else { 150 };
    let (sample, linear) = match (version, precision) {
        (4, 0) => (Sample::U8, false),
        (4, 1) => (Sample::U16, false),
        (4, 2) => (Sample::U32, true),
        (4, 3) => (Sample::Half, true),
        (4, 4) => (Sample::Float, true),
        (5 | 6, 400..=499) => (Sample::Half, precision < 450),
        (5 | 6, 500..=599) => (Sample::Float, precision < 550),
        (_, 100..=199) => (Sample::U8, precision < 150),
        (_, 200..=299) => (Sample::U16, precision < 250),
        (_, 300..=399) => (Sample::U32, precision < 350),
        (_, 500..=599) => (Sample::Half, precision < 550),
        (_, 600..=699) => (Sample::Float, precision < 650),
        (_, 700..=799) => (Sample::Double, precision < 750),
        _ => return Err(format!("This version of the GIMP format is not supported: {version}")),
    };

    let mut palette = Vec::new();
    let mut compression = 0;
    let mut dpi = 72.0;
    let mut icc = None;
    loop {
        let (kind, len) = (r.u32_be()?, r.u32_be()? as usize);
        if kind == 0 {
            break;
        }
        if kind == 1 {
            // The length is wrong in files of very old versions.
            let count = r.u32_be()? as usize;
            palette = r.take(count.min(256) * 3)?.to_vec();
            continue;
        }
        let data = r.take(len)?;
        let mut d = Reader::new(data);
        match kind {
            17 => compression = d.u8_be()?,
            19 => dpi = f64::from(d.f32_be()?),
            21 => {
                for (name, value) in parasites(data) {
                    if name == "icc-profile" {
                        icc = Some(value.to_vec());
                    }
                }
            }
            _ => {}
        }
    }
    let profile = icc.as_deref();
    let colors = |model| if linear { Colors::linear(model, profile) } else { Colors::new(model, profile) };
    let mut xcf = Xcf {
        bytes,
        version,
        width,
        height,
        compression,
        sample,
        linear,
        palette,
        rgb: colors(Model::Rgb),
        gray: colors(Model::Gray),
        notes: Notes::default(),
    };
    if base == 2 && xcf.palette.is_empty() {
        return Err(damaged());
    }
    let mut flat = Vec::new();
    loop {
        let at = xcf.pointer(&mut r)?;
        if at == 0 {
            break;
        }
        let index = flat.len();
        flat.push(xcf.layer(at, index)?);
    }
    if xcf.pointer(&mut r).is_ok_and(|at| at != 0) {
        xcf.notes.file("channels-left-out");
    }
    let nodes = nest(flat);
    let layers = tree::flatten(nodes, width, height);
    Ok(Imported::still(document(width, height, dpi, layers), xcf.notes))
}

/// Puts the layers into their groups: the paths tell where each one is.
fn nest(flat: Vec<(Vec<u32>, Node)>) -> Vec<Node> {
    let mut root: Vec<Node> = Vec::new();
    for (path, node) in flat {
        let mut place = &mut root;
        for index in path.iter().take(path.len().saturating_sub(1)) {
            let index = *index as usize;
            if place.get(index).is_none_or(|n| n.layer.layer_type != "folder") {
                break;
            }
            place = &mut place[index].children;
        }
        place.push(node);
    }
    root
}

fn string(r: &mut Reader) -> Result<String, String> {
    let len = r.u32_be()? as usize;
    Ok(String::from_utf8_lossy(r.take(len)?).trim_end_matches('\0').to_string())
}

fn parasites(data: &[u8]) -> Vec<(String, &[u8])> {
    let mut r = Reader::new(data);
    let mut list = Vec::new();
    while r.left() > 0 {
        let next = (|| {
            let name = string(&mut r)?;
            r.u32_be()?;
            let len = r.u32_be()? as usize;
            Ok::<_, String>((name, r.take(len)?))
        })();
        match next {
            Ok(parasite) => list.push(parasite),
            Err(_) => break,
        }
    }
    list
}

impl Xcf<'_> {
    fn pointer(&self, r: &mut Reader) -> Result<usize, String> {
        let at = if self.version >= 11 { r.u64_be()? } else { r.u32_be()?.into() };
        usize::try_from(at).map_err(|_| damaged())
    }

    fn props(&self, r: &mut Reader) -> Result<Props, String> {
        let mut props = Props { apply_mask: true, ..Default::default() };
        loop {
            let (kind, len) = (r.u32_be()?, r.u32_be()? as usize);
            let data = r.take(len)?;
            let mut d = Reader::new(data);
            match kind {
                0 => return Ok(props),
                5 => props.floating = true,
                6 => {
                    props.opacity.get_or_insert(d.u32_be()?.min(255) as f32 / 255.0);
                }
                7 => props.mode = Some(d.u32_be()?),
                8 => props.hidden = d.u32_be()? == 0,
                10 => props.lock_alpha = d.u32_be()? != 0,
                11 => props.apply_mask = d.u32_be()? != 0,
                15 => props.offset = (d.i32_be()?, d.i32_be()?),
                21 => {
                    for (name, value) in parasites(data) {
                        if name == "gimp-text-layer" {
                            props.text = Some(String::from_utf8_lossy(value).into_owned());
                        }
                    }
                }
                28 => props.lock_content = d.u32_be()? != 0,
                29 => props.group = true,
                30 => {
                    while d.left() >= 4 {
                        props.path.push(d.u32_be()?);
                    }
                }
                31 => props.collapsed = d.u32_be()? & 1 == 0,
                33 => props.opacity = Some(d.f32_be()?),
                34 => props.color = d.u32_be()?,
                35 => props.composite = d.i32_be()?,
                _ => {}
            }
        }
    }

    fn layer(&mut self, at: usize, index: usize) -> Result<(Vec<u32>, Node), String> {
        let mut r = Reader::at(self.bytes, at)?;
        let (width, height, kind) = (r.u32_be()?, r.u32_be()?, r.u32_be()?);
        let name = string(&mut r)?;
        let props = self.props(&mut r)?;
        let pixels = self.pointer(&mut r)?;
        let mask = self.pointer(&mut r)?;
        let mut layer = new_layer(format!("xcf-{index}"), &name, if props.group { "folder" } else { "raster" });
        layer.visible = !props.hidden;
        layer.opacity = props.opacity.unwrap_or(1.0).clamp(0.0, 1.0);
        layer.alpha_locked = props.lock_alpha;
        layer.locked = props.lock_content;
        layer.collapsed = props.collapsed;
        layer.color_label = color_label(props.color as i32);
        let mode = props.mode.unwrap_or(0);
        let (blend, title) = blend_mode(mode);
        set_blend(&mut layer, title, blend, &mut self.notes);
        if props.floating {
            self.notes.layer("floating-selection", &layer.name);
        }
        // Everything but plain painting shows only on what is below it, unless it is told otherwise.
        let plain = matches!(mode, 0 | 1 | 2 | 28 | 29 | 59 | 61);
        let inherit_alpha = if plain { props.composite == 2 } else { matches!(props.composite, i32::MIN..=0 | 2) };
        if props.composite == 3 || props.composite == 4 {
            self.notes.layer("composite-mode", &layer.name);
        }
        if self.version >= 20 && self.pointer(&mut r).is_ok_and(|effect| effect != 0) {
            self.notes.layer("layer-effects", &layer.name);
        }
        let offset = (i64::from(props.offset.0), i64::from(props.offset.1));
        if !props.group {
            let mut sink = TileSink::new(self.width, self.height);
            let blocks = self.tiles(pixels, (width, height), |data, count| self.to_rgba8(data, count, kind));
            match blocks {
                Ok(blocks) => {
                    for (x, y, w, h, rgba) in blocks {
                        sink.put(offset.0 + x as i64, offset.1 + y as i64, w, h, &rgba);
                    }
                    layer.tiles = sink.finish();
                }
                Err(_) => self.notes.layer("unreadable-layer", &layer.name),
            }
            let right = offset.0 + i64::from(width) > i64::from(self.width) || offset.1 + i64::from(height) > i64::from(self.height);
            if offset.0 < 0 || offset.1 < 0 || right {
                self.notes.layer("cropped", &layer.name);
            }
        }
        if let Some(info) = props.text.as_deref().and_then(|t| text_info(t, offset)) {
            layer.layer_type = "text".to_string();
            layer.text_data = Some(info.to_json());
        }
        if mask != 0 {
            match self.mask(mask, offset) {
                Ok(mut raw) => {
                    raw.enabled = props.apply_mask;
                    layer.mask = Some(raw);
                }
                Err(_) => self.notes.layer("unreadable-mask", &layer.name),
            }
        }
        Ok((props.path, Node { layer, children: Vec::new(), inherit_alpha, shows_alone: true }))
    }

    fn mask(&self, at: usize, offset: (i64, i64)) -> Result<RawMask, String> {
        let mut r = Reader::at(self.bytes, at)?;
        let size = (r.u32_be()?, r.u32_be()?);
        string(&mut r)?;
        self.props(&mut r)?;
        let pixels = self.pointer(&mut r)?;
        let blocks = self.tiles(pixels, size, |data, count| {
            let values = self.samples(data, count)?;
            // Masks are kept in linear light too, and count as they are.
            Ok(values.into_iter().map(super::pixels::to_8bit).collect())
        })?;
        let (width, height) = (i64::from(self.width), i64::from(self.height));
        let mut gray = vec![0; (width * height) as usize];
        for (x, y, w, h, values) in blocks {
            for row in 0..h {
                let (left, top) = (offset.0 + x as i64, offset.1 + (y + row) as i64);
                let (from, to) = (left.max(0), (left + w as i64).min(width));
                if (0..height).contains(&top) && from < to {
                    let line = &values[row * w..(row + 1) * w];
                    let at = (top * width) as usize;
                    gray[at + from as usize..at + to as usize]
                        .copy_from_slice(&line[(from - left) as usize..(to - left) as usize]);
                }
            }
        }
        Ok(canvas_mask(self.width, self.height, gray, 0))
    }

    /// Reads the tiles of a layer or mask and turns each into something else.
    fn tiles(
        &self,
        at: usize,
        size: (u32, u32),
        read: impl Fn(&[u8], usize) -> Result<Vec<u8>, String> + Sync,
    ) -> Result<Vec<(usize, usize, usize, usize, Vec<u8>)>, String> {
        let mut r = Reader::at(self.bytes, at)?;
        if (r.u32_be()?, r.u32_be()?) != size {
            return Err(damaged());
        }
        let bpp = r.u32_be()? as usize;
        if !(1..=32).contains(&bpp) {
            return Err(damaged());
        }
        let level = self.pointer(&mut r)?;
        let mut r = Reader::at(self.bytes, level)?;
        r.take(8)?;
        let (width, height) = (size.0 as usize, size.1 as usize);
        let count = width.div_ceil(TILE).checked_mul(height.div_ceil(TILE)).ok_or_else(damaged)?;
        if count > self.bytes.len() {
            return Err(damaged());
        }
        let places = (0..count).map(|_| self.pointer(&mut r)).collect::<Result<Vec<_>, _>>()?;
        let columns = width.div_ceil(TILE);
        let blocks = places.par_iter().enumerate().filter(|(_, at)| **at != 0).map(|(index, at)| {
            let (x, y) = (index % columns * TILE, index / columns * TILE);
            let (w, h) = (TILE.min(width - x), TILE.min(height - y));
            let data = self.unpack(*at, w * h, bpp)?;
            Ok((x, y, w, h, read(&data, w * h)?))
        });
        blocks.collect()
    }

    fn unpack(&self, at: usize, count: usize, bpp: usize) -> Result<Vec<u8>, String> {
        let mut r = Reader::at(self.bytes, at)?;
        match self.compression {
            0 => r.take(count * bpp).map(<[u8]>::to_vec),
            1 => {
                let mut out = vec![0; count * bpp];
                for byte in 0..bpp {
                    let mut px = 0;
                    while px < count {
                        let code = usize::from(r.u8_be()?);
                        let (len, repeat) = match code {
                            0..=126 => (code + 1, true),
                            127 => (usize::from(r.u16_be()?), true),
                            128 => (usize::from(r.u16_be()?), false),
                            _ => (256 - code, false),
                        };
                        if px + len > count {
                            return Err(damaged());
                        }
                        let values = r.take(if repeat { 1 } else { len })?;
                        for i in 0..len {
                            out[(px + i) * bpp + byte] = values[if repeat { 0 } else { i }];
                        }
                        px += len;
                    }
                }
                Ok(out)
            }
            2 => {
                let mut out = vec![0; count * bpp];
                flate2::read::ZlibDecoder::new(&self.bytes[r.pos..]).read_exact(&mut out).map_err(|_| damaged())?;
                Ok(out)
            }
            _ => Err(damaged()),
        }
    }

    fn samples(&self, data: &[u8], count: usize) -> Result<Vec<u16>, String> {
        let size = self.sample.size();
        if data.len() < count * size || !data.len().is_multiple_of(count * size) {
            return Err(damaged());
        }
        if self.sample == Sample::U8 {
            return Ok(data.iter().map(|v| wide(*v)).collect());
        }
        // Before version 12 the numbers are in the order of the computer, which was an Intel one.
        let big = self.version >= 12;
        let value = |bytes: &[u8]| {
            let number = |bytes: &mut dyn Iterator<Item = &u8>| bytes.fold(0u64, |v, b| v << 8 | u64::from(*b));
            let bits = if big { number(&mut bytes.iter()) } else { number(&mut bytes.iter().rev()) };
            match self.sample {
                Sample::U8 | Sample::U16 => bits as u16,
                Sample::U32 => (bits >> 16) as u16,
                Sample::Half => unit_to_16bit(half_to_f32(bits as u16)),
                Sample::Float => unit_to_16bit(f32::from_bits(bits as u32)),
                Sample::Double => unit_to_16bit(f64::from_bits(bits) as f32),
            }
        };
        Ok(data.chunks_exact(size).map(value).collect())
    }

    fn to_rgba8(&self, data: &[u8], count: usize, kind: u32) -> Result<Vec<u8>, String> {
        let channels = data.len() / count / self.sample.size();
        let expected = match kind {
            0 => 3,
            1 => 4,
            2 | 4 => 1,
            3 | 5 => 2,
            _ => return Err(damaged()),
        };
        // Indexes of a palette always take a byte.
        if kind >= 4 {
            if data.len() != count * expected {
                return Err(damaged());
            }
            let mut rgba = Vec::with_capacity(count * 4);
            for px in data.chunks_exact(expected) {
                let at = usize::from(px[0]) * 3;
                rgba.extend_from_slice(self.palette.get(at..at + 3).unwrap_or(&[0; 3]));
                rgba.push(px.get(1).copied().unwrap_or(255));
            }
            self.rgb.convert_rgba8(&mut rgba);
            return Ok(rgba);
        }
        if channels != expected {
            return Err(damaged());
        }
        if self.sample == Sample::U8 && kind == 1 && !self.linear && self.rgb.is_srgb() {
            return Ok(data.to_vec());
        }
        let values = self.samples(data, count)?;
        let with_alpha = kind == 1 || kind == 3;
        let used = channels - usize::from(with_alpha);
        let color: Vec<u16> = values.chunks_exact(channels).flat_map(|px| px[..used].iter().copied()).collect();
        let alpha: Vec<u16> = values.chunks_exact(channels).map(|px| if with_alpha { px[used] } else { u16::MAX }).collect();
        Ok(if used == 3 { &self.rgb } else { &self.gray }.to_rgba8(&color, &alpha))
    }
}

/// Reads `(text "Hello") (font "Sans Bold") (font-size 18.0) …`.
fn text_info(source: &str, (x, y): (i64, i64)) -> Option<TextInfo> {
    let field = |name: &str| {
        let at = source.find(&format!("({name} "))? + name.len() + 2;
        Some(source[at..].trim_start())
    };
    let quoted = |name: &str| {
        let mut out = Vec::new();
        let mut chars = field(name)?.strip_prefix('"')?.bytes();
        while let Some(c) = chars.next() {
            match c {
                b'"' => return Some(String::from_utf8_lossy(&out).into_owned()),
                b'\\' => match chars.next()? {
                    b'n' => out.push(b'\n'),
                    b't' => out.push(b'\t'),
                    first @ b'0'..=b'7' => {
                        let (a, b) = (chars.next()?, chars.next()?);
                        let digit = |c: u8| u32::from(c.wrapping_sub(b'0') & 7);
                        out.push((digit(first) * 64 + digit(a) * 8 + digit(b)) as u8);
                    }
                    other => out.push(other),
                },
                c => out.push(c),
            }
        }
        None
    };
    let word = |name: &str| field(name).map(|v| v.split([')', ' ']).next().unwrap_or_default().trim_matches('"'));
    let markup = quoted("markup").map(|m| {
        // Styles of single words are lost, the text stays.
        let mut plain = String::new();
        let mut inside = false;
        for c in m.chars() {
            match c {
                '<' => inside = true,
                '>' => inside = false,
                c if !inside => plain.push(c),
                _ => {}
            }
        }
        plain.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
    });
    let text = quoted("text").or(markup).filter(|t| !t.is_empty())?;
    let mut font = quoted("font").unwrap_or_default();
    // Newer files describe the font as `:family=Sans:style=Bold`.
    if let Some((_, family)) = font.split_once("family=") {
        font = family.split(':').next().unwrap_or_default().to_string() + if font.contains("Bold") { " Bold" } else { "" };
    }
    let has = |font: &str, style: &str| font.split([' ', ',']).any(|w| w.eq_ignore_ascii_case(style));
    let (bold, italic) = (has(&font, "bold"), has(&font, "italic") || has(&font, "oblique"));
    let styles = ["Bold", "Italic", "Oblique", "Regular", "Medium", "Light", "Semi-Bold", "Heavy", "Condensed"];
    let family: Vec<&str> = font.split([' ', ',']).filter(|w| !w.is_empty() && !styles.contains(w)).collect();
    let numbers = |v: &str| -> Vec<f64> { v.split([' ', ')', '(']).filter_map(|n| n.parse().ok()).take(3).collect() };
    let color = field("color").and_then(|c| c.strip_prefix("(color-rgb")).map(numbers).unwrap_or_default();
    let part = |i: usize| (color.get(i).copied().unwrap_or(0.0).clamp(0.0, 1.0) * 255.0).round() as u8;
    let generic = ["Sans", "Sans-serif", "Serif", "Monospace"];
    let family = family.join(" ");
    Some(TextInfo {
        text,
        font: (!generic.contains(&family.as_str())).then_some(family),
        size_px: word("font-size").and_then(|s| s.parse().ok()).unwrap_or(18.0),
        color: [part(0), part(1), part(2)],
        bold,
        italic,
        align: match word("justify") {
            Some("center") => "center",
            Some("right") => "right",
            _ => "left",
        },
        vertical: word("base-direction").is_some_and(|d| d.starts_with("ttb")),
        x: x as f64,
        y: y as f64,
    })
}

fn blend_mode(mode: u32) -> (Blend, &'static str) {
    use Blend::*;
    match mode {
        0 | 28 => (Exact("normal"), "Normal"),
        1 => (Near("normal"), "Dissolve"),
        2 | 29 => (Unknown, "Behind"),
        3 | 30 => (Exact("multiply"), "Multiply"),
        4 | 31 => (Exact("screen"), "Screen"),
        5 | 19 | 45 => (Near("soft-light"), "Soft light"),
        23 => (Exact("overlay"), "Overlay"),
        6 | 32 => (Exact("difference"), "Difference"),
        7 | 33 => (Exact("add-glow"), "Addition"),
        8 | 34 => (Exact("subtract"), "Subtract"),
        9 | 35 => (Exact("darken"), "Darken only"),
        10 | 36 => (Exact("lighten"), "Lighten only"),
        11 | 37 => (Near("hue"), "HSV Hue"),
        12 | 38 => (Near("saturation"), "HSV Saturation"),
        13 | 39 => (Near("color"), "HSL Color"),
        14 | 40 => (Near("luminosity"), "HSV Value"),
        15 | 41 => (Exact("divide"), "Divide"),
        16 | 42 => (Exact("color-dodge"), "Dodge"),
        17 | 43 => (Exact("color-burn"), "Burn"),
        18 | 44 => (Exact("hard-light"), "Hard light"),
        20 | 46 => (Near("subtract"), "Grain extract"),
        21 | 47 => (Near("linear-light"), "Grain merge"),
        24 => (Near("hue"), "LCh Hue"),
        25 => (Near("saturation"), "LCh Chroma"),
        26 => (Near("color"), "LCh Color"),
        27 => (Near("luminosity"), "LCh Lightness"),
        48 => (Exact("vivid-light"), "Vivid light"),
        49 => (Exact("pin-light"), "Pin light"),
        50 => (Exact("linear-light"), "Linear light"),
        51 => (Exact("hard-mix"), "Hard mix"),
        52 => (Exact("exclusion"), "Exclusion"),
        53 => (Exact("linear-burn"), "Linear burn"),
        54 => (Near("darker-color"), "Luma darken only"),
        55 => (Near("lighter-color"), "Luma lighten only"),
        56 => (Near("luminosity"), "Luminance"),
        22 | 57 => (Unknown, "Color erase"),
        58 => (Unknown, "Erase"),
        59 => (Exact("normal"), "Merge"),
        60 => (Unknown, "Split"),
        61 => (Exact("pass-through"), "Pass through"),
        _ => (Unknown, "?"),
    }
}
