//! TIFF: pages, layers of Photoshop, and every way to store the pixels.

use super::pixels::{half_to_f32, unit_to_16bit, wide, Colors, Model, TileSink};
use super::reader::Reader;
use super::{check_canvas, damaged, document, new_layer, paper_layer, Imported, Notes};
use crate::doc_wire::AssembledLayer;
use std::io::{Cursor, Read};
use tiff::decoder::{Decoder, DecodingResult, Limits};
use tiff::tags::Tag;
use tiff::ColorType;

const EXTRA_SAMPLES: Tag = Tag::ExtraSamples;
const ORIENTATION: Tag = Tag::Orientation;
const PAGE_NAME: Tag = Tag::Unknown(285);
const X_POSITION: Tag = Tag::Unknown(286);
const Y_POSITION: Tag = Tag::Unknown(287);
const ICC_PROFILE: Tag = Tag::Unknown(34675);
const PHOTOSHOP_LAYERS: Tag = Tag::Unknown(37724);

type File<'a> = Decoder<Cursor<&'a [u8]>>;

struct Page {
    name: String,
    x: i64,
    y: i64,
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

pub fn parse(bytes: &[u8]) -> Result<Imported, String> {
    match pages(bytes) {
        Ok(imported) => Ok(imported),
        // Rare compressions, such as JPEG of the first kind, are left to the system.
        Err(error) if !bytes_have_known_compression(bytes) => Err(error),
        Err(error) => match crate::wic_codec::decode_image_rgba8(bytes) {
            Ok((width, height, rgba)) => {
                check_canvas(width, height)?;
                let page = Page { name: String::new(), x: 0, y: 0, width, height, rgba };
                let mut notes = Notes::default();
                notes.file("tiff-first-page");
                Ok(assemble(vec![page], 300.0, notes))
            }
            Err(_) => Err(error),
        },
    }
}

/// The system shows a white picture instead of an error for the other ones.
fn bytes_have_known_compression(bytes: &[u8]) -> bool {
    let file = Decoder::new(Cursor::new(bytes)).ok();
    let kind = file.and_then(|mut f| f.find_tag_unsigned::<u32>(Tag::Compression).ok().flatten());
    matches!(kind, None | Some(1..=8 | 32773 | 32946))
}

fn pages(bytes: &[u8]) -> Result<Imported, String> {
    let open = |e: tiff::TiffError| match e {
        tiff::TiffError::UnsupportedError(what) => format!("This kind of TIFF is not supported: {what}"),
        _ => damaged(),
    };
    let mut file = Decoder::new(Cursor::new(bytes)).map_err(open)?.with_limits(Limits::unlimited());
    let mut notes = Notes::default();
    let mut pages = Vec::new();
    let mut dpi = 0.0;
    for index in 0.. {
        // Bit 0 is a smaller copy of another page, bit 2 a mask.
        let kind = file.find_tag_unsigned::<u32>(Tag::NewSubfileType).ok().flatten().unwrap_or(0);
        if index == 0 || kind & 5 == 0 {
            let (dpu, unit) = resolution(&mut file);
            if index == 0 {
                dpi = dpu.0 * unit;
                if let Some(imported) = photoshop_layers(&mut file, dpi, bytes)? {
                    return Ok(imported);
                }
            }
            match page(&mut file, dpu, bytes) {
                Ok(page) => pages.push(page),
                Err(error) if pages.is_empty() => return Err(error),
                Err(_) => notes.layer("unreadable-layer", &format!("Page {}", index + 1)),
            }
        }
        if !file.more_images() || pages.len() >= 1000 {
            break;
        }
        if file.next_image().is_err() {
            notes.file("damaged-part");
            break;
        }
    }
    Ok(assemble(pages, if dpi > 0.0 { dpi } else { 300.0 }, notes))
}

fn assemble(pages: Vec<Page>, dpi: f64, mut notes: Notes) -> Imported {
    let left = pages.iter().map(|p| p.x).min().unwrap_or(0).min(0);
    let top = pages.iter().map(|p| p.y).min().unwrap_or(0).min(0);
    let limit = i64::from(crate::doc_wire::MAX_CANVAS_DIM);
    let width = pages.iter().map(|p| p.x - left + i64::from(p.width)).max().unwrap_or(1).min(limit) as u32;
    let height = pages.iter().map(|p| p.y - top + i64::from(p.height)).max().unwrap_or(1).min(limit) as u32;
    let count = pages.len();
    // Pages that let the ones below show through are layers. Others are separate sheets.
    let sheets = count > 1 && pages.iter().all(|p| p.rgba.chunks_exact(4).all(|px| px[3] == 255));
    let mut layers: Vec<AssembledLayer> = Vec::new();
    for (index, page) in pages.into_iter().enumerate() {
        let id = if count == 1 { super::PICTURE_ID.to_string() } else { format!("tiff-{index}") };
        let name = match (page.name.is_empty(), count) {
            (false, _) => page.name,
            (true, 1) => "Image".to_string(),
            _ => format!("Page {}", index + 1),
        };
        let mut layer = new_layer(id, &name, "raster");
        layer.visible = !sheets || index == 0;
        let mut sink = TileSink::new(width, height);
        sink.put(page.x - left, page.y - top, page.width as usize, page.height as usize, &page.rgba);
        layer.tiles = sink.finish();
        layers.push(layer);
    }
    if sheets {
        notes.file("pages-as-layers");
    } else {
        layers.reverse();
    }
    layers.push(paper_layer([255; 3], count == 1 || sheets));
    Imported::still(document(width, height, dpi, layers), notes)
}

/// Dots per unit across and down, and how many units are an inch. 0 if the file doesn't tell.
fn resolution(file: &mut File) -> ((f64, f64), f64) {
    let unit = match file.find_tag_unsigned::<u16>(Tag::ResolutionUnit).ok().flatten() {
        Some(3) => 2.54,
        Some(1) => 0.0,
        _ => 1.0,
    };
    let mut get = |tag| number(file, tag).filter(|v| *v > 0.0).unwrap_or(0.0);
    ((get(Tag::XResolution), get(Tag::YResolution)), unit)
}

/// Some programs write JPEG as brightness and two colors, and call it RGB. Only then are the
/// second and third parts smaller than the first.
fn jpeg_has_half_colors(file: &mut File, bytes: &[u8]) -> bool {
    if file.find_tag_unsigned::<u32>(Tag::Compression).ok().flatten() != Some(7) {
        return false;
    }
    let start = [Tag::StripOffsets, Tag::TileOffsets].into_iter().find_map(|tag| file.get_tag_u64_vec(tag).ok()?.first().copied());
    let Some(mut data) = start.and_then(|at| bytes.get(usize::try_from(at).ok()? + 2..)) else { return false };
    while let [0xff, kind, high, low, rest @ ..] = data {
        if matches!(kind, 0xc0..=0xc2) {
            // Bits, height, width, count, then the number, sampling and table of each part
            return rest.get(7).is_some_and(|sampling| *sampling != 0x11);
        }
        let len = usize::from(*high) << 8 | usize::from(*low);
        data = data.get(2 + len..).unwrap_or_default();
    }
    false
}

fn number(file: &mut File, tag: Tag) -> Option<f64> {
    use tiff::decoder::ifd::Value;
    let value = match file.find_tag(tag).ok()?? {
        Value::Rational(a, b) => f64::from(a) / f64::from(b),
        Value::SRational(a, b) => f64::from(a) / f64::from(b),
        value => value.into_f64().ok()?,
    };
    value.is_finite().then_some(value)
}

/// `dpu`: dots per unit of the file, in which the place of a page is given.
fn page(file: &mut File, dpu: (f64, f64), bytes: &[u8]) -> Result<Page, String> {
    let failed = |e: tiff::TiffError| match e {
        tiff::TiffError::UnsupportedError(what) => format!("This kind of TIFF is not supported: {what}"),
        _ => damaged(),
    };
    let (width, height) = file.dimensions().map_err(failed)?;
    check_canvas(width, height)?;
    let color = file.colortype().map_err(failed)?;
    let photometric = file.find_tag_unsigned::<u16>(Tag::PhotometricInterpretation).ok().flatten().unwrap_or(1);
    let icc = file.get_tag_u8_vec(ICC_PROFILE).ok();
    let extra = file.get_tag_u16_vec(EXTRA_SAMPLES).ok();
    let (samples, depth) = match color {
        ColorType::Gray(d) | ColorType::Palette(d) => (1, d),
        ColorType::GrayA(d) => (2, d),
        ColorType::RGB(d) | ColorType::YCbCr(d) | ColorType::Lab(d) => (3, d),
        ColorType::RGBA(d) | ColorType::CMYK(d) => (4, d),
        ColorType::CMYKA(d) => (5, d),
        ColorType::Multiband { bit_depth, num_samples } => (usize::from(num_samples), bit_depth),
        _ => return Err("This kind of TIFF is not supported.".to_string()),
    };
    let model = match (color, photometric) {
        (ColorType::Palette(_), _) => Model::Rgb,
        (ColorType::Lab(_), _) | (_, 8..=10) => Model::Lab,
        (ColorType::CMYK(_) | ColorType::CMYKA(_), _) | (_, 5) => Model::Cmyk,
        (ColorType::Gray(_) | ColorType::GrayA(_), _) | (_, 0 | 1) => Model::Gray,
        _ => Model::Rgb,
    };
    let palette = matches!(color, ColorType::Palette(_));
    let used = if palette { 1 } else { model.channels() };
    if samples < used {
        return Err(damaged());
    }

    let mut data = DecodingResult::U8(Vec::new());
    let layout = file.read_image_to_buffer(&mut data).map_err(failed)?;
    let count = width as usize * height as usize;
    let planar = layout.planes > 1;
    let floating = matches!(data, DecodingResult::F16(_) | DecodingResult::F32(_) | DecodingResult::F64(_));
    let mut values = to_16bit(data, model, depth, width as usize * if planar { 1 } else { samples }, palette);
    if values.len() < count * samples {
        return Err(damaged());
    }
    if color == ColorType::YCbCr(8) || color == ColorType::RGB(8) && jpeg_has_half_colors(file, bytes) {
        for px in values.chunks_exact_mut(3) {
            let [y, cb, cr] = [px[0], px[1], px[2]].map(|v| f32::from(v) / 257.0);
            let rgb = [y + 1.402 * (cr - 128.0), y - 0.344_14 * (cb - 128.0) - 0.714_14 * (cr - 128.0), y + 1.772 * (cb - 128.0)];
            px.copy_from_slice(&rgb.map(|v| wide(v.round().clamp(0.0, 255.0) as u8)));
        }
    }
    let sample = |px: usize, channel: usize| if planar { values[channel * count + px] } else { values[px * samples + channel] };

    let mut colors = Vec::with_capacity(count * model.channels());
    if palette {
        let map = file.get_tag_u16_vec(Tag::ColorMap).map_err(failed)?;
        let size = map.len() / 3;
        // Some programs wrote 8 bits into the 16 of the table.
        let narrow = map.iter().all(|v| *v < 256);
        for px in 0..count {
            let index = usize::from(sample(px, 0)).min(size.saturating_sub(1));
            for part in 0..3 {
                let v = map.get(part * size + index).copied().unwrap_or(0);
                colors.push(if narrow { v * 257 } else { v });
            }
        }
    } else {
        for px in 0..count {
            for channel in 0..used {
                let v = sample(px, channel);
                // CIELab stores a and b as signed numbers.
                let signed = model == Model::Lab && channel > 0 && photometric == 8;
                colors.push(match (model == Model::Lab && !floating, depth) {
                    (true, 8) => if signed { wide((v / 257) as u8 ^ 0x80) } else { v },
                    (true, 16) => {
                        let v = if signed { v ^ 0x8000 } else { v };
                        if photometric == 8 && channel == 0 { v } else { (u32::from(v) * 257 / 256).min(65535) as u16 }
                    }
                    _ => v,
                });
            }
        }
    }
    // Extra channels are often saved selections. Only the ones marked as opacity are.
    let kinds = extra.clone().unwrap_or_default();
    let alpha_at = match (kinds.iter().position(|k| matches!(k, 1 | 2)), &extra) {
        (Some(at), _) => Some(used + at),
        (None, None) if samples == used + 1 => Some(used),
        _ => None,
    };
    let premultiplied = alpha_at.is_some_and(|at| kinds.get(at - used) == Some(&1));
    let alpha: Vec<u16> = match alpha_at {
        Some(at) if at < samples => (0..count).map(|px| sample(px, at)).collect(),
        _ => vec![u16::MAX; count],
    };
    if premultiplied && model != Model::Lab {
        for (color, a) in colors.chunks_exact_mut(model.channels()).zip(&alpha) {
            if *a != 0 && *a != u16::MAX {
                for c in color {
                    *c = ((u32::from(*c) * 65535 + u32::from(*a) / 2) / u32::from(*a)).min(65535) as u16;
                }
            }
        }
    }
    let convert = match (&icc, floating, model) {
        // Pictures with a wide range count light.
        (None, true, Model::Rgb) => Colors::linear(Model::Rgb, None),
        _ => Colors::new(model, icc.as_deref()),
    };
    let rgba = convert.to_rgba8(&colors, &alpha);
    let orientation = file.find_tag_unsigned::<u16>(ORIENTATION).ok().flatten().unwrap_or(1);
    let (width, height, rgba) = turn(width, height, rgba, orientation);
    let mut place = |tag, dpi: f64| number(file, tag).map_or(0, |v| (v * dpi).round().clamp(-1e6, 1e6) as i64);
    let (x, y) = (place(X_POSITION, dpu.0), place(Y_POSITION, dpu.1));
    let name = file.get_tag_ascii_string(PAGE_NAME).unwrap_or_default().trim_end_matches('\0').trim().to_string();
    Ok(Page { name, x, y, width, height, rgba })
}

/// All sample types as 16 bits. Palette indexes stay as they are.
fn to_16bit(data: DecodingResult, model: Model, depth: u8, row: usize, palette: bool) -> Vec<u16> {
    let float = |i: usize, v: f32| match model {
        Model::Lab => {
            if i % 3 == 0 { unit_to_16bit(v / 100.0) } else { unit_to_16bit((v + 128.0) / 255.0) }
        }
        _ => unit_to_16bit(v),
    };
    match data {
        DecodingResult::U8(v) if depth < 8 => {
            // Rows of packed values start at a new byte.
            let bits = usize::from(depth);
            let max = (1u16 << bits) - 1;
            let mut out = Vec::with_capacity(v.len() * 8 / bits);
            for line in v.chunks_exact((row * bits).div_ceil(8).max(1)) {
                for i in 0..row {
                    let at = i * bits;
                    let pair = u16::from(line[at / 8]) << 8 | u16::from(line.get(at / 8 + 1).copied().unwrap_or(0));
                    let value = pair >> (16 - bits - at % 8) & max;
                    out.push(if palette { value } else { (u32::from(value) * 65535 / u32::from(max)) as u16 });
                }
            }
            out
        }
        DecodingResult::U8(v) if palette => v.into_iter().map(u16::from).collect(),
        DecodingResult::U8(v) => v.into_iter().map(wide).collect(),
        DecodingResult::U16(v) if depth < 16 && !palette => {
            let max = (1u32 << depth) - 1;
            v.into_iter().map(|v| (u32::from(v) * 65535 / max).min(65535) as u16).collect()
        }
        DecodingResult::U16(v) => v,
        DecodingResult::U32(v) => v.into_iter().map(|v| (v >> 16) as u16).collect(),
        DecodingResult::U64(v) => v.into_iter().map(|v| (v >> 48) as u16).collect(),
        DecodingResult::I8(v) => v.into_iter().map(|v| wide(v as u8 ^ 0x80)).collect(),
        DecodingResult::I16(v) => v.into_iter().map(|v| v as u16 ^ 0x8000).collect(),
        DecodingResult::I32(v) => v.into_iter().map(|v| ((v as u32 ^ 0x8000_0000) >> 16) as u16).collect(),
        DecodingResult::I64(v) => v.into_iter().map(|v| ((v as u64 ^ 1 << 63) >> 48) as u16).collect(),
        DecodingResult::F16(v) => v.into_iter().enumerate().map(|(i, v)| float(i, half_to_f32(v.to_bits()))).collect(),
        DecodingResult::F32(v) => v.into_iter().enumerate().map(|(i, v)| float(i, v)).collect(),
        DecodingResult::F64(v) => v.into_iter().enumerate().map(|(i, v)| float(i, v as f32)).collect(),
    }
}

/// Turns a picture as its orientation tag says.
pub fn turn(width: u32, height: u32, rgba: Vec<u8>, orientation: u16) -> (u32, u32, Vec<u8>) {
    if !(2..=8).contains(&orientation) {
        return (width, height, rgba);
    }
    let (w, h) = (width as usize, height as usize);
    let (out_w, out_h) = if orientation >= 5 { (h, w) } else { (w, h) };
    let mut out = vec![0; rgba.len()];
    for y in 0..out_h {
        for x in 0..out_w {
            let (sx, sy) = match orientation {
                2 => (w - 1 - x, y),
                3 => (w - 1 - x, h - 1 - y),
                4 => (x, h - 1 - y),
                5 => (y, x),
                6 => (y, h - 1 - x),
                7 => (w - 1 - y, h - 1 - x),
                _ => (w - 1 - y, x),
            };
            let (to, from) = ((y * out_w + x) * 4, (sy * w + sx) * 4);
            out[to..to + 4].copy_from_slice(&rgba[from..from + 4]);
        }
    }
    (out_w as u32, out_h as u32, out)
}

// ---------------------------------------------------------------------------
// Layers of Photoshop
// ---------------------------------------------------------------------------

fn photoshop_layers(file: &mut File, dpi: f64, bytes: &[u8]) -> Result<Option<Imported>, String> {
    let Ok(data) = file.get_tag_u8_vec(PHOTOSHOP_LAYERS) else { return Ok(None) };
    let Ok((width, height)) = file.dimensions() else { return Ok(None) };
    check_canvas(width, height)?;
    let photometric = file.find_tag_unsigned::<u16>(Tag::PhotometricInterpretation).ok().flatten().unwrap_or(2);
    let color_mode = match photometric {
        0 | 1 => 1,
        5 => 4,
        8..=10 => 9,
        _ => 3,
    };
    let little = bytes.starts_with(b"II");
    let read = || -> Result<Option<(Vec<AssembledLayer>, u16)>, String> {
        let Some((section, depth, long)) = layer_section(&data, little)? else { return Ok(None) };
        let layers = crate::psd_parser::parse_layer_section(&section, long, (width, height), depth, color_mode)?;
        Ok(Some((layers, depth)))
    };
    // If anything about them is odd, the flattened picture still opens.
    let Ok(Some((mut layers, _))) = read() else { return Ok(None) };
    if layers.is_empty() {
        return Ok(None);
    }
    if let Some(colors) = file.get_tag_u8_vec(ICC_PROFILE).ok().map(|icc| Colors::new(Model::Rgb, Some(&icc))) {
        for tile in layers.iter_mut().flat_map(|l| &mut l.tiles) {
            colors.convert_rgba8(&mut tile.rgba);
        }
    }
    let dpi = if dpi > 0.0 { dpi } else { 300.0 };
    let mut doc = document(width, height, dpi, layers);
    if color_mode == 1 {
        doc.color_mode = "grayscale".to_string();
    }
    Ok(Some(Imported::still(doc, Notes::default())))
}

/// Numbers of the file's own byte order, copied into the big-endian order of a PSD.
struct Copy<'a> {
    from: Reader<'a>,
    to: Vec<u8>,
    little: bool,
}

impl Copy<'_> {
    fn number(&mut self, len: usize) -> Result<u64, String> {
        let mut bytes = self.from.take(len)?.to_vec();
        if self.little {
            bytes.reverse();
        }
        self.to.extend_from_slice(&bytes);
        Ok(bytes.iter().fold(0, |v, b| v << 8 | u64::from(*b)))
    }

    fn bytes(&mut self, len: usize) -> Result<(), String> {
        self.to.extend_from_slice(self.from.take(len)?);
        Ok(())
    }

    fn patch_length(&mut self, at: usize, size: usize) {
        let len = (self.to.len() - at - size) as u64;
        self.to[at..at + size].copy_from_slice(&len.to_be_bytes()[8 - size..]);
    }
}

/// Finds the layers in the Photoshop block and gives them as the layer section of a PSD, with the
/// depth of the channels and whether lengths have 64 bits.
fn layer_section(data: &[u8], little: bool) -> Result<Option<(Vec<u8>, u16, bool)>, String> {
    let start = data.iter().position(|b| *b == 0).ok_or_else(damaged)? + 1;
    if !data.starts_with(b"Adobe Photoshop Document Data") {
        return Ok(None);
    }
    let mut r = Reader::at(data, start)?;
    let key = |bytes: [u8; 4]| if little { [bytes[3], bytes[2], bytes[1], bytes[0]] } else { bytes };
    while r.left() >= 12 {
        let signature = key(r.array()?);
        let long = match &signature {
            b"8BIM" => false,
            b"8B64" => true,
            _ => return Ok(None),
        };
        let name = key(r.array()?);
        let len = match (long, little) {
            (false, false) => u64::from(r.u32_be()?),
            (false, true) => u64::from(r.u32_le()?),
            (true, false) => r.u64_be()?,
            (true, true) => r.u64_le()?,
        } as usize;
        let block = r.take(len)?;
        r.pos = (r.pos + (4 - len % 4) % 4).min(data.len());
        let depth = match &name {
            b"Layr" => 8,
            b"Lr16" => 16,
            b"Lr32" => 32,
            _ => continue,
        };
        if block.is_empty() {
            continue;
        }
        return Ok(Some((copy_layers(block, little, long, depth)?, depth, long)));
    }
    Ok(None)
}

fn copy_layers(block: &[u8], little: bool, long: bool, depth: u16) -> Result<Vec<u8>, String> {
    let size = if long { 8 } else { 4 };
    let mut c = Copy { from: Reader::new(block), to: vec![0; size], little };
    let count = (c.number(2)? as u16 as i16).unsigned_abs();
    let mut channels = Vec::new();
    for _ in 0..count {
        let mut rect = [0i32; 4];
        for side in &mut rect {
            *side = c.number(4)? as u32 as i32;
        }
        let number = c.number(2)?;
        let mut ids = Vec::new();
        for _ in 0..number {
            let id = c.number(2)? as u16 as i16;
            let at = c.to.len();
            ids.push((id, at, c.number(size)? as usize));
        }
        c.number(4)?; // 8BIM
        c.number(4)?; // blend mode
        c.bytes(4)?;
        let extra_at = c.to.len();
        let extra = c.number(4)? as usize;
        let end = c.from.pos.checked_add(extra).ok_or_else(damaged)?;
        let mask_at = c.to.len();
        let mask = c.number(4)? as usize;
        let mask_end = c.from.pos.checked_add(mask).ok_or_else(damaged)?;
        let mut mask_rect = [0i32; 4];
        if mask >= 20 {
            for side in &mut mask_rect {
                *side = c.number(4)? as u32 as i32;
            }
            c.bytes(4)?;
        }
        c.from = Reader::at(block, mask_end)?;
        c.patch_length(mask_at, 4);
        let ranges = c.number(4)? as usize;
        c.bytes(ranges)?;
        let name = usize::from(*c.from.bytes.get(c.from.pos).ok_or_else(damaged)?);
        c.bytes((1 + name).next_multiple_of(4))?;
        while c.from.pos + 12 <= end {
            let start = c.to.len();
            let signature = c.number(4)? as u32;
            let key = (c.number(4)? as u32).to_be_bytes();
            let wide_length = signature == u32::from_be_bytes(*b"8B64");
            let len_at = c.to.len();
            let len = c.number(if wide_length { 8 } else { 4 })? as usize;
            let content = c.from.take(len)?;
            c.from.pos = (c.from.pos + (4 - len % 4) % 4).min(end);
            let mut inner = Copy { from: Reader::new(content), to: Vec::new(), little };
            let copied = match &key {
                b"luni" => (|| {
                    inner.number(4)?;
                    while inner.from.left() >= 2 {
                        inner.number(2)?;
                    }
                    Ok::<_, String>(())
                })(),
                b"lsct" | b"lsdk" | b"lspf" => (|| {
                    while inner.from.left() >= 4 {
                        inner.number(4)?;
                    }
                    Ok(())
                })(),
                _ => Err(String::new()),
            };
            // Nothing else is used.
            if copied.is_err() {
                c.to.truncate(start);
                continue;
            }
            c.to.extend_from_slice(&inner.to);
            c.patch_length(len_at, if wide_length { 8 } else { 4 });
        }
        c.from = Reader::at(block, end)?;
        c.patch_length(extra_at, 4);
        for (id, at, len) in ids {
            let [top, left, bottom, right] = if id == -2 { mask_rect } else { rect };
            let (w, h) = (right.saturating_sub(left).max(0) as usize, bottom.saturating_sub(top).max(0) as usize);
            channels.push((at, len, w, h));
        }
    }
    for (at, len, w, h) in channels {
        let channel = c.from.take(len)?;
        let start = c.to.len();
        if little {
            c.to.extend(swap_channel(channel, w, h, depth)?);
        } else {
            c.to.extend_from_slice(channel);
        }
        let written = (c.to.len() - start) as u64;
        c.to[at..at + size].copy_from_slice(&written.to_be_bytes()[8 - size..]);
    }
    c.patch_length(0, size);
    Ok(c.to)
}

/// Turns the numbers inside the pixels of a channel around.
fn swap_channel(channel: &[u8], width: usize, height: usize, depth: u16) -> Result<Vec<u8>, String> {
    if channel.len() < 2 {
        return Ok(channel.to_vec());
    }
    let (kind, data) = (u16::from_le_bytes([channel[0], channel[1]]), &channel[2..]);
    let bytes = usize::from(depth / 8);
    let swap = |data: &mut [u8]| {
        for sample in data.chunks_exact_mut(bytes) {
            sample.reverse();
        }
    };
    let mut out = kind.to_be_bytes().to_vec();
    match kind {
        1 => {
            let counts = data.get(..height * 2).ok_or_else(damaged)?;
            out.extend(counts.chunks_exact(2).flat_map(|c| [c[1], c[0]]));
            out.extend_from_slice(&data[height * 2..]);
        }
        2 | 3 if bytes == 2 => {
            let mut plain = Vec::new();
            let limit = (width * height * bytes) as u64;
            flate2::read::ZlibDecoder::new(data).take(limit).read_to_end(&mut plain).map_err(|_| damaged())?;
            if kind == 3 {
                for row in plain.chunks_exact_mut(width * 2) {
                    let mut last = 0u16;
                    for px in row.chunks_exact_mut(2) {
                        last = last.wrapping_add(u16::from_le_bytes([px[0], px[1]]));
                        px.copy_from_slice(&last.to_le_bytes());
                    }
                }
            }
            swap(&mut plain);
            out = vec![0, 0];
            out.extend(plain);
        }
        _ => {
            let from = out.len();
            out.extend_from_slice(data);
            if kind == 0 {
                swap(&mut out[from..]);
            }
        }
    }
    Ok(out)
}
