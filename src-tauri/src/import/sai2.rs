//! PaintTool SAI 2. The structure of the file was found out by the libsai project and by the
//! people who described the vector and text layers after it.

use super::pixels::TileSink;
use super::reader::Reader;
use super::tree::{self, set_blend, Blend, Node};
use super::{canvas_mask, check_canvas, damaged, document, new_layer, paper_layer, svg, vector_sai2, Imported, Notes, TextInfo};
use rayon::prelude::*;

pub const MAGIC: &[u8] = b"SAI-CANVAS-TYPE0";
const TILE: usize = 32;
/// The brightest color and full opacity
pub const FULL: u32 = 0x4000;

type Tag = [u8; 4];

struct Part<'a> {
    kind: Tag,
    id: u32,
    bytes: &'a [u8],
}

#[derive(Clone, Copy, Default)]
struct Area {
    x: i64,
    y: i64,
    across: usize,
    down: usize,
}

fn read_area(r: &mut Reader) -> Result<Area, String> {
    let (x, y) = (r.i32_le()?.into(), r.i32_le()?.into());
    let (across, down) = (r.u32_le()? as usize, r.u32_le()? as usize);
    if across > 1 << 16 || down > 1 << 16 {
        return Err(damaged());
    }
    Ok(Area { x, y, across, down })
}

#[derive(Default)]
struct Layer {
    id: u32,
    kind: Tag,
    area: Area,
    blend: Tag,
    opacity: u32,
    depth: u8,
    locks: u8,
    visible: bool,
    clipped: bool,
    name: String,
    mask: Option<(u32, Area, bool)>,
    floating: Option<(u32, Area)>,
    /// Pixels are either full or empty, this is the limit in percent.
    binary: Option<u32>,
    effects: bool,
}

fn read_layer(bytes: &[u8]) -> Result<Layer, String> {
    let mut r = Reader::at(bytes, 4)?;
    let mut layer = Layer { id: r.u32_le()?, ..Default::default() };
    r.take(4)?;
    let number = r.u32_le()?;
    layer.kind = r.array()?;
    r.take(8)?;
    layer.area = read_area(&mut r)?;
    layer.blend = r.array()?;
    layer.opacity = r.u32_le()?;
    layer.depth = r.u8_be()?;
    layer.locks = r.u8_be()?;
    layer.visible = r.u8_be()? != 0;
    layer.clipped = r.u8_be()? & 1 != 0;
    while r.left() >= 8 {
        let name: Tag = r.array()?;
        if name == [0; 4] {
            break;
        }
        let len = r.u32_le()? as usize;
        let data = r.take(len)?;
        let mut d = Reader::new(data);
        match &name {
            b"name" => {
                let len = usize::from(d.u16_le()?);
                let text: Vec<u16> = d.take(len * 2)?.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
                layer.name = String::from_utf16_lossy(&text);
            }
            b"lmsk" => {
                let (id, area) = (d.u32_le()?, read_area(&mut d)?);
                layer.mask = Some((id, area, d.take(2)?[1] != 0));
            }
            b"lflo" => layer.floating = Some((d.u32_le()?, read_area(&mut d)?)),
            b"ceff" if data.starts_with(b"cbin") => {
                d.take(4)?;
                layer.binary = Some(d.u32_le()?.min(100));
            }
            b"ptex" | b"frng" | b"ceff" | b"bton" | b"mflo" => layer.effects = true,
            _ => {}
        }
    }
    match number {
        0 => {}
        // A copy
        n if n >> 31 == 1 => layer.name += &format!("({})", n & 0x7fff_ffff),
        n => layer.name += &n.to_string(),
    }
    Ok(layer)
}

pub fn parse(bytes: &[u8]) -> Result<Imported, String> {
    let mut r = Reader::at(bytes, MAGIC.len())?;
    let gray = r.u8_be()? == 1;
    let paper = r.u8_be()?;
    r.take(2)?;
    let (width, height) = (r.u32_le()?, r.u32_le()?);
    check_canvas(width, height)?;
    let dpi = f64::from(r.u32_le()?) / 65536.0 * 2.54;
    let count = r.u32_le()? as usize;
    r.take(20)?;
    let paper_color: [u8; 4] = r.array()?;
    r.take(4)?;
    if count > r.left() / 16 {
        return Err(damaged());
    }
    let mut table = Vec::with_capacity(count);
    for _ in 0..count {
        table.push((r.array::<4>()?, r.u32_le()?, r.u64_le()? as usize));
    }
    let mut notes = Notes::default();
    let mut parts = Vec::with_capacity(count);
    for (index, (kind, id, start)) in table.iter().enumerate() {
        let end = table.get(index + 1).map_or(bytes.len(), |next| next.2);
        match bytes.get(*start..end.min(bytes.len())) {
            Some(bytes) => parts.push(Part { kind: *kind, id: *id, bytes }),
            None => notes.file("damaged-part"),
        }
    }

    let file = Sai2 { parts, width, height, channels: if gray { 2 } else { 4 } };
    let mut layers = Vec::new();
    for part in file.parts.iter().filter(|p| &p.kind == b"layr") {
        match read_layer(part.bytes) {
            Ok(layer) => layers.push(layer),
            Err(_) => notes.file("damaged-part"),
        }
    }
    let read: Vec<_> = layers.par_iter().map(|layer| file.build(layer)).collect();
    // The list is from top to bottom, a folder before what is in it.
    let mut open: Vec<Vec<Node>> = vec![Vec::new()];
    let close = |open: &mut Vec<Vec<Node>>, depth: usize| {
        while open.len() > depth + 1 {
            let children = open.pop().unwrap_or_default();
            if let Some(folder) = open.last_mut().and_then(|l| l.last_mut()) {
                folder.children = children;
            }
        }
    };
    for (layer, (node, more)) in layers.iter().zip(read) {
        notes.append(more);
        let Some(node) = node else { continue };
        let mut depth = usize::from(layer.depth);
        close(&mut open, depth);
        depth = depth.min(open.len() - 1);
        let is_folder = node.layer.layer_type == "folder";
        open[depth].push(node);
        if is_folder {
            open.push(Vec::new());
        }
    }
    close(&mut open, 0);
    let mut nodes = open.pop().unwrap_or_default();
    let color = match paper >> 4 {
        1 => [0; 3],
        2 => [paper_color[2], paper_color[1], paper_color[0]],
        _ => [255; 3],
    };
    nodes.push(Node::new(paper_layer(color, paper & 1 != 0)));
    Ok(Imported::still(document(width, height, dpi, tree::flatten(nodes, width, height)), notes))
}

struct Sai2<'a> {
    parts: Vec<Part<'a>>,
    width: u32,
    height: u32,
    channels: usize,
}

/// Values of the tiles that are there, each with its column and row on the canvas.
type Tiles = Vec<(i64, i64, Vec<u16>)>;

impl Sai2<'_> {
    fn part(&self, kind: &Tag, id: u32) -> Option<&[u8]> {
        self.parts.iter().find(|p| p.kind == *kind && p.id == id).map(|p| p.bytes)
    }

    fn build(&self, from: &Layer) -> (Option<Node>, Notes) {
        let mut notes = Notes::default();
        if matches!(&from.kind, b"pers" | b"grid" | b"symm") {
            notes.layer("rulers", &from.name);
            return (None, notes);
        }
        let is_folder = &from.kind == b"fold";
        let kind = if is_folder { "folder" } else { "raster" };
        let mut layer = new_layer(format!("sai2-{}", from.id), &from.name, kind);
        layer.visible = from.visible;
        layer.opacity = from.opacity.min(100) as f32 / 100.0;
        layer.clipped = from.clipped;
        layer.alpha_locked = from.locks & 1 != 0 && !is_folder;
        layer.locked = from.locks & 0x82 != 0;
        let (blend, title) = blend_mode(&from.blend);
        set_blend(&mut layer, title, blend, &mut notes);
        if from.effects {
            notes.layer("layer-effects", &from.name);
        }
        let mut sink = TileSink::new(self.width, self.height);
        let drawn = match &from.kind {
            b"norm" => self.pixels(from, &mut sink),
            b"liwk" | b"shap" => {
                notes.layer("vector-flattened", &from.name);
                let data = self.part(&from.kind, from.id).unwrap_or_default();
                vector_sai2::draw(data, &from.kind == b"liwk", self.width, self.height)
                    .map(|rgba| sink.put(0, 0, self.width as usize, self.height as usize, &rgba))
            }
            b"text" => self.text(from, &mut sink).map(|info| {
                layer.layer_type = "text".to_string();
                layer.text_data = Some(info.to_json());
            }),
            b"fold" => Ok(()),
            _ => Err(damaged()),
        };
        if drawn.is_err() {
            notes.layer("unreadable-layer", &from.name);
        }
        layer.tiles = sink.finish();
        if let Some((id, area, enabled)) = from.mask {
            match self.part(b"mpix", id).ok_or_else(damaged).and_then(|part| read_tiles(part, area, 1)) {
                Ok(tiles) => {
                    let (width, height) = (i64::from(self.width), i64::from(self.height));
                    let mut gray = vec![MASK_OUTSIDE; (width * height) as usize];
                    for (column, row, values) in tiles {
                        for (i, value) in values.iter().enumerate() {
                            let x = column * TILE as i64 + (i % TILE) as i64;
                            let y = row * TILE as i64 + (i / TILE) as i64;
                            if (0..width).contains(&x) && (0..height).contains(&y) {
                                gray[(y * width + x) as usize] = to_8bit((*value).into(), FULL);
                            }
                        }
                    }
                    let mut mask = canvas_mask(self.width, self.height, gray, MASK_OUTSIDE);
                    mask.enabled = enabled;
                    layer.mask = Some(mask);
                }
                Err(_) => notes.layer("unreadable-mask", &from.name),
            }
        }
        (Some(Node::new(layer)), notes)
    }

    fn pixels(&self, layer: &Layer, sink: &mut TileSink) -> Result<(), String> {
        let read = |kind, id, area: Area| -> Result<Tiles, String> {
            if area.across == 0 || area.down == 0 {
                return Ok(Vec::new());
            }
            read_tiles(self.part(kind, id).ok_or_else(damaged)?, area, self.channels)
        };
        let mut tiles = read(b"lpix", layer.id, layer.area)?;
        // A part that was cut out and is being moved lies over the layer.
        if let Some((id, area)) = layer.floating {
            for (column, row, top) in read(b"fpix", id, area)? {
                match tiles.iter_mut().find(|(c, r, _)| (*c, *r) == (column, row)) {
                    Some((_, _, below)) => {
                        for (to, from) in below.chunks_exact_mut(self.channels).zip(top.chunks_exact(self.channels)) {
                            let left = FULL.saturating_sub(from[self.channels - 1].into());
                            for (to, from) in to.iter_mut().zip(from) {
                                *to = from.saturating_add(((u32::from(*to) * left + FULL / 2) / FULL) as u16);
                            }
                        }
                    }
                    None => tiles.push((column, row, top)),
                }
            }
        }
        for (column, row, mut values) in tiles {
            if let Some(limit) = layer.binary {
                let limit = limit * FULL / 100;
                values.iter_mut().for_each(|v| *v = if u32::from(*v) > limit { FULL as u16 } else { 0 });
            }
            let rgba: Vec<u8> = values.chunks_exact(self.channels).flat_map(to_rgba8).collect();
            sink.put(column * TILE as i64, row * TILE as i64, TILE, TILE, &rgba);
        }
        Ok(())
    }

    /// Text is kept without its picture, so it is drawn here with the fonts of this computer.
    fn text(&self, layer: &Layer, sink: &mut TileSink) -> Result<TextInfo, String> {
        let mut r = Reader::new(self.part(b"text", layer.id).ok_or_else(damaged)?);
        if &r.array::<4>()? != b"text" {
            return Err(damaged());
        }
        let (x, y) = (r.f64_le()?, r.f64_le()?);
        let flags = r.array::<4>()?;
        let mut matrix = [1.0, 0.0, 0.0, 1.0];
        let mut fonts = Vec::new();
        let mut info = TextInfo {
            text: String::new(),
            font: None,
            size_px: 0.0,
            color: [0; 3],
            bold: false,
            italic: false,
            align: "left",
            vertical: flags[0] & 1 != 0,
            x,
            y,
        };
        while r.left() >= 8 {
            let name: Tag = r.array()?;
            if name == [0; 4] {
                break;
            }
            let len = r.u32_le()? as usize;
            let mut d = Reader::new(r.take(len)?);
            if &name == b"tvec" {
                matrix = [d.f64_le()?, d.f64_le()?, d.f64_le()?, d.f64_le()?];
            } else if &name == b"data" && len > 0 {
                for _ in 0..d.u32_le()?.min(1000) {
                    let len = usize::from(d.u16_le()?);
                    let units: Vec<u16> = d.take(len * 2)?.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
                    fonts.push(String::from_utf16_lossy(&units).trim_end_matches('\0').to_string());
                }
                if &d.array::<4>()? != b"text" {
                    return Err(damaged());
                }
                let len = d.u32_le()? as usize;
                for code in d.take(len)?.chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])) {
                    // The style of the first letter counts for all of them.
                    let started = !info.text.is_empty();
                    let value = code & 0xff_ffff;
                    match code >> 24 {
                        0 => info.text.extend(char::from_u32(value).filter(|c| *c != '\0').map(|c| if c == '\r' { '\n' } else { c })),
                        _ if started => {}
                        1 => info.font = fonts.get(value as usize).cloned(),
                        2 => (info.bold, info.italic) = (value & 4 != 0, value & 8 != 0),
                        3 => info.size_px = value.into(),
                        4 => info.color = [(value >> 16) as u8, (value >> 8) as u8, value as u8],
                        5 => info.size_px = f64::from(value) / 100.0,
                        _ => {}
                    }
                }
            }
        }
        if info.font.is_none() {
            info.font = fonts.first().cloned();
        }
        if info.size_px <= 0.0 {
            info.size_px = 24.0;
        }
        let picture = svg::text(&info, matrix, self.width, self.height);
        if let Some(rgba) = svg::render(&picture, self.width, self.height) {
            sink.put(0, 0, self.width as usize, self.height as usize, &rgba);
        }
        Ok(info)
    }
}

/// Outside of its tiles a mask is like this.
const MASK_OUTSIDE: u8 = 0;

pub fn to_8bit(value: u32, full: u32) -> u8 {
    ((value.min(full) * 255 + full / 2) / full.max(1)) as u8
}

/// The colors are multiplied by the opacity.
pub fn to_rgba8(px: &[u16]) -> [u8; 4] {
    let alpha = u32::from(px[px.len() - 1]).min(FULL);
    if alpha == 0 {
        return [0; 4];
    }
    let part = |i: usize| to_8bit(px[i].into(), alpha);
    let (b, g, r) = if px.len() == 4 { (part(0), part(1), part(2)) } else { (part(0), part(0), part(0)) };
    [r, g, b, to_8bit(alpha, FULL)]
}

fn read_tiles(part: &[u8], area: Area, channels: usize) -> Result<Tiles, String> {
    if area.across == 0 || area.down == 0 {
        return Ok(Vec::new());
    }
    let mut r = Reader::new(part);
    if &r.array::<4>()? != b"dpcm" {
        return Err(damaged());
    }
    let sizes = (0..area.down).map(|_| r.u32_le()).collect::<Result<Vec<_>, _>>()?;
    let mut rows = Vec::with_capacity(sizes.len());
    for (row, size) in sizes.iter().enumerate() {
        rows.push((area.y + row as i64, r.take(*size as usize)?));
    }
    let read: Result<Vec<Tiles>, String> =
        rows.par_iter().map(|(row, bytes)| read_row(bytes, *row, area, channels)).collect();
    Ok(read?.into_iter().flatten().collect())
}

fn read_row(bytes: &[u8], row: i64, area: Area, channels: usize) -> Result<Tiles, String> {
    let mut r = Reader::new(bytes);
    let mut tiles = Vec::new();
    let mut column = 0;
    loop {
        if r.u8_be()? != 0xff {
            return Err(damaged());
        }
        let kind = r.u8_be()? >> 4;
        if kind == 0xf {
            return Ok(tiles);
        }
        if column >= area.across {
            return Err(damaged());
        }
        let place = area.x + column as i64;
        match kind {
            0 => column += usize::from(r.u16_le()?) + 1,
            5 => {
                let value = (0..channels).map(|_| r.u16_le()).collect::<Result<Vec<_>, _>>()?;
                tiles.push((place, row, value.repeat(TILE * TILE)));
                column += 1;
            }
            0xa => {
                let len = usize::from(r.u16_le()?);
                tiles.push((place, row, read_tile(r.take(len)?, channels)?));
                column += 1;
            }
            _ => return Err(damaged()),
        }
    }
}

/// Numbers of different length in bits, from the lowest one.
struct Bits<'a> {
    bytes: &'a [u8],
    at: usize,
    buffer: u64,
    count: u32,
}

impl Bits<'_> {
    fn peek(&mut self) -> u64 {
        while self.count <= 56 && self.at < self.bytes.len() {
            self.buffer |= u64::from(self.bytes[self.at]) << self.count;
            self.at += 1;
            self.count += 8;
        }
        self.buffer
    }

    fn skip(&mut self, count: u32) -> Result<(), String> {
        self.count = self.count.checked_sub(count).ok_or_else(damaged)?;
        self.buffer >>= count;
        Ok(())
    }
}

fn read_tile(bytes: &[u8], channels: usize) -> Result<Vec<u16>, String> {
    const PIXELS: usize = TILE * TILE;
    let mut bits = Bits { bytes, at: 0, buffer: 0, count: 0 };
    let mut tile = vec![0; PIXELS * channels];
    for channel in 0..channels {
        let mut deltas = [0i32; PIXELS];
        let mut at = 0;
        while at < PIXELS {
            let buffer = bits.peek();
            let zeros = buffer.trailing_zeros();
            if zeros > 7 {
                return Err(damaged());
            }
            let code = zeros * 2 + (buffer >> (zeros + 1) & 1) as u32;
            bits.skip(zeros + 2)?;
            match code {
                0 => at += 1,
                15 => {
                    at += 8 + (bits.peek() & 127) as usize;
                    bits.skip(7)?;
                }
                _ => {
                    let value = bits.peek();
                    bits.skip(code + 1)?;
                    let top = 1u64 << code;
                    let size = ((top | value & (top - 1)) - 1) as i32;
                    deltas[at] = if value & top != 0 { -size } else { size };
                    at += 1;
                }
            }
        }
        if at > PIXELS {
            return Err(damaged());
        }
        let mut above = [0i32; TILE];
        for y in 0..TILE {
            let (mut left, mut corner) = (0, 0);
            for (x, above) in above.iter_mut().enumerate() {
                let i = y * TILE + x;
                let guess = (left + *above - corner).clamp(0, FULL as i32);
                corner = *above;
                left = i32::from((guess + deltas[i]) as u16);
                *above = left;
                tile[i * channels + channel] = left as u16;
            }
        }
    }
    Ok(tile)
}

fn blend_mode(tag: &Tag) -> (Blend, &'static str) {
    use Blend::*;
    match tag {
        b"pass" => (Exact("pass-through"), "Pass"),
        b"norm" => (Exact("normal"), "Normal"),
        b"mult" => (Exact("multiply"), "Multiply"),
        b"scrn" => (Exact("screen"), "Screen"),
        b"over" => (Exact("overlay"), "Overlay"),
        b"sub " => (Exact("linear-burn"), "Shade"),
        b"add " => (Exact("add-glow"), "Shine"),
        b"sbad" => (Near("linear-light"), "Shade/Shine"),
        b"burn" => (Near("color-burn"), "Burn"),
        b"ddge" => (Near("color-dodge-glow"), "Dodge"),
        b"bndg" => (Near("vivid-light"), "Burn/Dodge"),
        b"slit" => (Exact("soft-light"), "Soft Light"),
        b"hlit" => (Exact("hard-light"), "Hard Light"),
        b"plit" => (Exact("pin-light"), "Pin Light"),
        b"ilit" => (Near("hard-mix"), "Hard Mix"),
        b"dark" => (Exact("darken"), "Darken"),
        b"litn" => (Exact("lighten"), "Lighten"),
        b"drkc" => (Exact("darker-color"), "Darken Color"),
        b"litc" => (Exact("lighter-color"), "Lighten Color"),
        b"cdif" => (Exact("difference"), "Difference"),
        b"excl" => (Exact("exclusion"), "Exclude"),
        b"fsub" => (Exact("subtract"), "Subtract"),
        b"fdiv" => (Exact("divide"), "Divide"),
        b"hue " => (Exact("hue"), "Hue"),
        b"sat " => (Exact("saturation"), "Saturation"),
        b"col " => (Exact("color"), "Color"),
        b"lum " => (Exact("luminosity"), "Luminosity"),
        b"lbrn" => (Exact("linear-burn"), "[TS] Linear Burn"),
        b"lddg" => (Near("add-glow"), "[TS] Linear Dodge"),
        b"llit" => (Exact("linear-light"), "[TS] Linear Light"),
        b"cbrn" => (Exact("color-burn"), "[TS] Color Burn"),
        b"cddg" => (Exact("color-dodge"), "[TS] Color Dodge"),
        b"vlit" => (Exact("vivid-light"), "[TS] Vivid Light"),
        b"hmix" => (Exact("hard-mix"), "[TS] Hard Mix"),
        b"diff" => (Exact("difference"), "[TS] Difference"),
        _ => (Unknown, "?"),
    }
}
