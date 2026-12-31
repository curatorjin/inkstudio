//! Krita documents.

use super::pixels::{half_to_f32, unit_to_16bit, unpack_lzf, wide, Colors, Model, TileSink};
use super::tree::{self, set_blend, Blend, Node};
use super::zip::Zip;
use super::{canvas_mask, check_canvas, damaged, document, new_layer, svg, timeline, xml, Imported, Notes};
use crate::doc_wire::{AssembledLayer, RawMask, RawTile};
use ink_engine::LayerColorLabel;
use rayon::prelude::*;
use roxmltree::Node as Xml;
use std::collections::HashMap;

pub fn parse(bytes: &[u8]) -> Result<Imported, String> {
    let zip = Zip::open(bytes)?;
    let text = xml::text(&zip.read("maindoc.xml")?);
    let doc = xml::parse(&text)?;
    let image = doc.descendants().find(|n| n.tag_name().name().eq_ignore_ascii_case("image")).ok_or_else(damaged)?;
    let size = |name| xml::integer(image, name).unwrap_or(0).max(0) as u32;
    let (width, height) = (size("width"), size("height"));
    check_canvas(width, height)?;
    let name = image.attribute("name").unwrap_or_default().to_string();
    // The folder is named after the image, but not always letter by letter.
    let root = if zip.names().any(|n| n.starts_with(&format!("{name}/layers/"))) {
        name
    } else {
        let first = zip.names().find_map(|n| n.split_once("/layers/").map(|(root, _)| root.to_string()));
        first.unwrap_or(name)
    };
    let icc = zip.read(&format!("{root}/annotations/icc")).ok().map(|icc| icc.into_owned());
    let mut reader = KraReader {
        zip,
        root,
        icc,
        space: image.attribute("colorspacename").unwrap_or("RGBA").to_string(),
        width,
        height,
        notes: Notes::default(),
        rows: Vec::new(),
        next: 0,
        by_uuid: HashMap::new(),
    };
    for layer in image.descendants().filter(|n| n.has_tag_name_ignoring_ns("layer")) {
        for key in ["uuid", "name"] {
            if let Some(id) = layer.attribute(key) {
                reader.by_uuid.entry(id.to_string()).or_insert(layer);
            }
        }
    }
    let mut nodes = match xml::child(image, "layers") {
        Some(layers) => reader.layers(layers, 0)?,
        None => Vec::new(),
    };
    if let Some(background) = xml::child(image, "ProjectionBackgroundColor").and_then(|n| n.attribute("ColorData")) {
        if let Some([b, g, r, 255]) = <[u8; 4]>::try_from(super::base64::decode(background)).ok() {
            nodes.push(Node::new(super::paper_layer([r, g, b], true)));
        }
    }
    let animation = xml::child(image, "animation");
    let value = |tag: &str, name: &str| animation.and_then(|a| xml::child(a, tag)).and_then(|n| xml::number(n, name));
    let last_key = reader.rows.iter().flat_map(|(_, cels)| cels.iter().map(|c| c.0)).max().unwrap_or(0);
    let frames = (value("range", "to").unwrap_or(0.0).clamp(0.0, 3599.0) as usize).max(last_key) + 1;
    let timeline = timeline(value("framerate", "value").unwrap_or(24.0), frames, std::mem::take(&mut reader.rows));
    let dpi = xml::number(image, "x-res").unwrap_or(72.0);
    let layers = tree::flatten(nodes, width, height);
    Ok(Imported { doc: document(width, height, dpi, layers), notes: reader.notes.into_vec(), timeline })
}

trait TagName {
    fn has_tag_name_ignoring_ns(&self, name: &str) -> bool;
}

impl TagName for Xml<'_, '_> {
    fn has_tag_name_ignoring_ns(&self, name: &str) -> bool {
        self.is_element() && self.tag_name().name().eq_ignore_ascii_case(name)
    }
}

struct KraReader<'a, 'x, 'i> {
    zip: Zip<'a>,
    root: String,
    icc: Option<Vec<u8>>,
    space: String,
    width: u32,
    height: u32,
    notes: Notes,
    /// Rows of the animation: the folder and its frames.
    rows: Vec<(Option<String>, Vec<(usize, String)>)>,
    next: usize,
    by_uuid: HashMap<String, Xml<'x, 'i>>,
}

impl<'x, 'i> KraReader<'_, 'x, 'i> {
    fn file(&self, name: &str) -> Option<Vec<u8>> {
        self.zip.read(&format!("{}/layers/{name}", self.root)).ok().map(|b| b.into_owned())
    }

    fn id(&mut self) -> String {
        self.next += 1;
        format!("kra-{}", self.next)
    }

    fn layers(&mut self, parent: Xml<'x, 'i>, depth: usize) -> Result<Vec<Node>, String> {
        let mut nodes = Vec::new();
        for item in xml::elements(parent).filter(|n| n.has_tag_name_ignoring_ns("layer")) {
            if depth < 100 {
                self.layer(item, depth, &mut nodes)?;
            }
        }
        Ok(nodes)
    }

    fn layer(&mut self, item: Xml<'x, 'i>, depth: usize, nodes: &mut Vec<Node>) -> Result<(), String> {
        let kind = item.attribute("nodetype").or(item.attribute("layertype")).unwrap_or("paintlayer").to_ascii_lowercase();
        let name = item.attribute("name").unwrap_or_default();
        let file = item.attribute("filename").unwrap_or_default();
        let folder = kind == "grouplayer";
        let mut layer = new_layer(self.id(), name, if folder { "folder" } else { "raster" });
        layer.visible = item.attribute("visible") != Some("0");
        layer.opacity = xml::number(item, "opacity").unwrap_or(255.0).clamp(0.0, 255.0) as f32 / 255.0;
        layer.locked = xml::flag(item, "locked");
        layer.collapsed = xml::flag(item, "collapsed");
        layer.color_label = color_label(xml::integer(item, "colorlabel").unwrap_or(0));
        let locked_channels = item.attribute("channellockflags").unwrap_or_default();
        layer.alpha_locked = locked_channels.len() > 1 && locked_channels.ends_with('0');
        let op = item.attribute("compositeop").unwrap_or("normal");
        set_blend(&mut layer, op, blend_mode(op), &mut self.notes);
        if folder && xml::flag(item, "passthrough") {
            layer.blend_mode = "pass-through".to_string();
        }
        let channels = item.attribute("channelflags").unwrap_or_default();
        let inherit_alpha = channels.len() > 1 && channels.ends_with('0');
        if channels.len() > 1 && channels[..channels.len() - 1].contains('0') {
            self.notes.layer("channels-off", &layer.name);
        }
        if item.attribute("layerstyle").is_some_and(|s| !s.is_empty()) {
            self.notes.layer("layer-effects", &layer.name);
        }
        let offset = |item: Xml| {
            let at = |name| i64::from(xml::integer(item, name).unwrap_or(0));
            (at("x"), at("y"))
        };
        let mut children = Vec::new();
        match kind.as_str() {
            "grouplayer" => {
                if let Some(layers) = xml::child(item, "layers") {
                    children = self.layers(layers, depth + 1)?;
                }
            }
            "paintlayer" => {
                if let Some(frames) = item.attribute("keyframes").and_then(|f| self.file(f)) {
                    children = self.frames(&mut layer, item, &frames);
                }
                if children.is_empty() {
                    match self.paint(item, file, (0, 0)) {
                        Some(tiles) => layer.tiles = tiles,
                        None => self.notes.layer("unreadable-layer", &layer.name),
                    }
                }
            }
            "shapelayer" => {
                let content = self.file(&format!("{file}.shapelayer/content.svg"));
                match content.and_then(|svg| svg::render(&xml::text(&svg), self.width, self.height)) {
                    Some(rgba) => {
                        let mut sink = TileSink::new(self.width, self.height);
                        sink.put(0, 0, self.width as usize, self.height as usize, &rgba);
                        layer.tiles = sink.finish();
                        self.notes.layer("vector-flattened", &layer.name);
                    }
                    None => self.notes.layer("unreadable-layer", &layer.name),
                }
            }
            "clonelayer" => {
                let source = [item.attribute("clonefromuuid"), item.attribute("clonefrom")];
                let source = source.into_iter().flatten().find_map(|id| self.by_uuid.get(id)).copied();
                let tiles = source.and_then(|s| self.paint(s, s.attribute("filename")?, offset(item)));
                match tiles {
                    Some(tiles) => {
                        layer.tiles = tiles;
                        self.notes.layer("clone-flattened", &layer.name);
                    }
                    None => self.notes.layer("clone-missing", &layer.name),
                }
            }
            "adjustmentlayer" => {
                let filter = item.attribute("filtername").unwrap_or_default();
                let config = self.file(&format!("{file}.filterconfig")).unwrap_or_default();
                let Some((data, exact)) = adjustment(filter, &params(&config)) else {
                    self.notes.detail("adjustment-missing", Some(filter), &layer.name);
                    return Ok(());
                };
                if !exact {
                    self.notes.detail("adjustment-near", Some(filter), &layer.name);
                }
                layer.layer_type = "adjustment".to_string();
                layer.adjustment_data = Some(data);
                layer.mask = self.selection(file, offset(item));
            }
            "generatorlayer" => {
                let generator = item.attribute("generatorname").unwrap_or_default();
                let config = params(&self.file(&format!("{file}.filterconfig")).unwrap_or_default());
                match (generator, config.get("color").and_then(|c| solid_color(c))) {
                    ("color", Some([r, g, b])) => {
                        layer.solid_fill_hex = Some(format!("#{r:02x}{g:02x}{b:02x}"));
                        layer.mask = self.selection(file, offset(item));
                    }
                    _ => {
                        self.notes.detail("fill-missing", Some(generator), &layer.name);
                        return Ok(());
                    }
                }
            }
            "filelayer" => {
                self.notes.layer("linked-file", &layer.name);
                return Ok(());
            }
            "referenceimages" => {
                self.notes.file("reference-images");
                return Ok(());
            }
            _ => {
                self.notes.layer("unreadable-layer", &layer.name);
                return Ok(());
            }
        }

        // Masks from top to bottom. A filter mask is the same as a correction layer clipped to its layer.
        let mut filters = Vec::new();
        let lists = [xml::child(item, "masks"), xml::child(item, "layers")];
        // Those of a group are among its layers.
        for mask in lists.into_iter().flatten().flat_map(|m| xml::elements(m)).filter(|m| m.has_tag_name("mask")) {
            let kind = mask.attribute("nodetype").unwrap_or_default().to_ascii_lowercase();
            let visible = mask.attribute("visible") != Some("0");
            let file = mask.attribute("filename").unwrap_or_default();
            match kind.as_str() {
                "transparencymask" => {
                    if let Some(mut new) = self.selection(file, offset(mask)) {
                        new.enabled = visible;
                        layer.mask = Some(match layer.mask.take() {
                            Some(old) => combine_masks(old, new),
                            None => new,
                        });
                    }
                }
                "filtermask" if visible => {
                    let filter = mask.attribute("filtername").unwrap_or_default();
                    let config = self.file(&format!("{file}.filterconfig")).unwrap_or_default();
                    match adjustment(filter, &params(&config)).filter(|_| !inherit_alpha) {
                        Some((data, exact)) => {
                            let title = mask.attribute("name").unwrap_or(filter);
                            let mut filter_layer = new_layer(self.id(), title, "adjustment");
                            filter_layer.adjustment_data = Some(data);
                            filter_layer.mask = self.selection(file, offset(mask));
                            filter_layer.clipped = true;
                            filters.push(Node::new(filter_layer));
                            if !exact {
                                self.notes.detail("adjustment-near", Some(filter), &layer.name);
                            }
                        }
                        None => self.notes.detail("adjustment-missing", Some(filter), &layer.name),
                    }
                }
                "transformmask" if visible => self.notes.layer("transform-mask", &layer.name),
                "colorizemask" if visible => self.notes.layer("colorize-mask", &layer.name),
                // Selections are only a tool, and hidden masks do nothing.
                _ => {}
            }
        }
        nodes.append(&mut filters);
        nodes.push(Node { layer, children, inherit_alpha, shows_alone: false });
        Ok(())
    }

    /// The frames of an animated layer. The layer itself becomes the folder that holds them.
    fn frames(&mut self, layer: &mut AssembledLayer, item: Xml, keyframes: &[u8]) -> Vec<Node> {
        let text = xml::text(keyframes);
        let Ok(doc) = xml::parse(&text) else { return Vec::new() };
        let mut frames = Vec::new();
        for channel in doc.descendants().filter(|n| n.has_tag_name_ignoring_ns("channel")) {
            if channel.attribute("name") != Some("content") {
                if xml::elements(channel).count() > 0 {
                    self.notes.layer("animated-property", &layer.name);
                }
                continue;
            }
            for key in xml::elements(channel).filter(|n| n.has_tag_name_ignoring_ns("keyframe")) {
                let Some(time) = xml::integer(key, "time").filter(|t| (0..3600).contains(t)) else { continue };
                let place = xml::child(key, "offset").unwrap_or(key);
                let at = |name| i64::from(xml::integer(place, name).unwrap_or(0));
                if let Some(file) = key.attribute("frame") {
                    frames.push((time as usize, file.to_string(), (at("x"), at("y"))));
                }
            }
        }
        frames.sort_by_key(|f| f.0);
        frames.dedup_by_key(|f| f.0);
        if frames.len() < 2 {
            return Vec::new();
        }
        layer.layer_type = "folder".to_string();
        let mut cels = Vec::new();
        let mut nodes = Vec::new();
        for (time, file, offset) in frames {
            let mut cel = new_layer(self.id(), &format!("{} {}", layer.name, time + 1), "raster");
            match self.paint(item, &file, offset) {
                Some(tiles) => cel.tiles = tiles,
                None => self.notes.layer("unreadable-layer", &cel.name),
            }
            cels.push((time, cel.id.clone()));
            nodes.push(Node::new(cel));
        }
        self.rows.push((Some(layer.id.clone()), cels));
        nodes.reverse();
        nodes
    }

    /// Pixels of the paint layer `item`, saved as `file`.
    fn paint(&self, item: Xml, file: &str, (dx, dy): (i64, i64)) -> Option<Vec<RawTile>> {
        let data = self.file(file)?;
        let space = item.attribute("colorspacename").unwrap_or(&self.space);
        let own = item.attribute("filename").and_then(|f| self.file(&format!("{f}.icc")));
        let space = Space::new(space, own.as_deref().or(self.icc.as_deref()))?;
        let device = Device::parse(&data).ok()?;
        if device.pixel_size != space.pixel_size() {
            return None;
        }
        let x = i64::from(xml::integer(item, "x").unwrap_or(0)) + dx;
        let y = i64::from(xml::integer(item, "y").unwrap_or(0)) + dy;
        let mut sink = TileSink::new(self.width, self.height);
        if let Some(px) = self.file(&format!("{file}.defaultpixel")).filter(|px| px.len() == space.pixel_size()) {
            let px = space.to_rgba8(&px);
            if px[3] != 0 {
                let block = px.repeat(256 * 256);
                for ty in 0..self.height.div_ceil(256) {
                    for tx in 0..self.width.div_ceil(256) {
                        sink.put((tx * 256).into(), (ty * 256).into(), 256, 256, &block);
                    }
                }
            }
        }
        for tiles in device.tiles.chunks(256) {
            let blocks: Vec<_> = tiles.par_iter().map(|tile| Some((tile, space.to_rgba8(&device.unpack(tile).ok()?)))).collect();
            for block in blocks {
                let (tile, rgba) = block?;
                sink.put(x + tile.x, y + tile.y, device.width, device.height, &rgba);
            }
        }
        Some(sink.finish())
    }

    fn selection(&self, file: &str, (x, y): (i64, i64)) -> Option<RawMask> {
        let data = [".pixelselection", ".selection", ""].iter().find_map(|end| self.file(&format!("{file}{end}")))?;
        let device = Device::parse(&data).ok().filter(|d| d.pixel_size == 1)?;
        let default = self.file(&format!("{file}.pixelselection.defaultpixel"));
        let outside = default.and_then(|px| px.first().copied()).unwrap_or(0);
        let (width, height) = (i64::from(self.width), i64::from(self.height));
        let mut gray = vec![outside; (width * height) as usize];
        for tile in &device.tiles {
            let pixels = device.unpack(tile).ok()?;
            for (row, line) in pixels.chunks_exact(device.width).enumerate() {
                let (left, top) = (x + tile.x, y + tile.y + row as i64);
                let (from, to) = (left.max(0), (left + device.width as i64).min(width));
                if (0..height).contains(&top) && from < to {
                    let at = (top * width) as usize;
                    gray[at + from as usize..at + to as usize]
                        .copy_from_slice(&line[(from - left) as usize..(to - left) as usize]);
                }
            }
        }
        Some(canvas_mask(self.width, self.height, gray, outside))
    }
}

fn combine_masks(mut a: RawMask, b: RawMask) -> RawMask {
    if !b.enabled {
        return a;
    }
    if !a.enabled {
        return b;
    }
    for (a, b) in a.gray.iter_mut().zip(&b.gray) {
        *a = ((u16::from(*a) * u16::from(*b) + 127) / 255) as u8;
    }
    a.default_color = a.default_color.min(b.default_color);
    a
}

/// A saved grid of tiles.
struct Device<'a> {
    width: usize,
    height: usize,
    pixel_size: usize,
    tiles: Vec<Tile<'a>>,
}

struct Tile<'a> {
    x: i64,
    y: i64,
    data: &'a [u8],
}

impl<'a> Device<'a> {
    fn parse(data: &'a [u8]) -> Result<Self, String> {
        let mut at = 0;
        let mut line = || -> Result<&'a str, String> {
            let len = data.get(at..).and_then(|d| d.iter().take(200).position(|b| *b == b'\n')).ok_or_else(damaged)?;
            let line = std::str::from_utf8(&data[at..at + len]).map_err(|_| damaged())?;
            at += len + 1;
            Ok(line.trim())
        };
        let mut header = HashMap::new();
        let count = loop {
            let (key, value) = line()?.split_once(' ').ok_or_else(damaged)?;
            let value: usize = value.trim().parse().map_err(|_| damaged())?;
            if key == "DATA" {
                break value;
            }
            header.insert(key, value);
        };
        let get = |key| header.get(key).copied().filter(|v| (1..=1024).contains(v)).ok_or_else(damaged);
        let mut device =
            Device { width: get("TILEWIDTH")?, height: get("TILEHEIGHT")?, pixel_size: get("PIXELSIZE")?, tiles: Vec::new() };
        for _ in 0..count {
            let len = data.get(at..).and_then(|d| d.iter().take(100).position(|b| *b == b'\n')).ok_or_else(damaged)?;
            let head = std::str::from_utf8(&data[at..at + len]).map_err(|_| damaged())?;
            at += len + 1;
            let mut parts = head.split(',');
            let mut next = || parts.next().ok_or_else(damaged);
            let x = next()?.trim().parse().map_err(|_| damaged())?;
            let y = next()?.trim().parse().map_err(|_| damaged())?;
            next()?;
            let size: usize = next()?.trim().parse().map_err(|_| damaged())?;
            let end = at.checked_add(size).ok_or_else(damaged)?;
            device.tiles.push(Tile { x, y, data: data.get(at..end).ok_or_else(damaged)? });
            at = end;
        }
        Ok(device)
    }

    /// The pixels of a tile, channel by channel for each pixel.
    fn unpack(&self, tile: &Tile) -> Result<Vec<u8>, String> {
        let count = self.width * self.height;
        let len = count * self.pixel_size;
        let (flag, data) = tile.data.split_first().ok_or_else(damaged)?;
        if *flag == 0 {
            return data.get(..len).map(<[u8]>::to_vec).ok_or_else(damaged);
        }
        // Compressed tiles hold all first bytes, then all second bytes and so on.
        let planes = unpack_lzf(data, len)?;
        let mut out = vec![0; len];
        for (byte, plane) in planes.chunks_exact(count).enumerate() {
            for (px, v) in out.chunks_exact_mut(self.pixel_size).zip(plane) {
                px[byte] = *v;
            }
        }
        Ok(out)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Depth {
    U8,
    U16,
    F16,
    F32,
}

struct Space {
    colors: Colors,
    depth: Depth,
}

impl Space {
    fn new(id: &str, icc: Option<&[u8]>) -> Option<Self> {
        let id = id.to_ascii_uppercase();
        let depth = match () {
            _ if id.ends_with("F32") => Depth::F32,
            _ if id.ends_with("F16") => Depth::F16,
            _ if id.ends_with("16") || id == "LABA" => Depth::U16,
            _ => Depth::U8,
        };
        let model = match () {
            _ if id.starts_with("RGB") => Model::Rgb,
            _ if id.starts_with("GRAY") => Model::Gray,
            _ if id.starts_with("CMYK") => Model::Cmyk,
            _ if id.starts_with("LAB") => Model::Lab,
            _ if id.starts_with("XYZ") => Model::Xyz,
            _ if id.starts_with("YCBCR") => Model::YCbCr,
            _ => return None,
        };
        Some(Self { colors: Colors::new(model, icc), depth })
    }

    fn pixel_size(&self) -> usize {
        let bytes = match self.depth {
            Depth::U8 => 1,
            Depth::U16 | Depth::F16 => 2,
            Depth::F32 => 4,
        };
        (self.colors.model.channels() + 1) * bytes
    }

    fn to_rgba8(&self, pixels: &[u8]) -> Vec<u8> {
        let model = self.colors.model;
        let integer = matches!(self.depth, Depth::U8 | Depth::U16);
        // Whole numbers are stored as BGR.
        let swap = model == Model::Rgb && integer;
        if self.depth == Depth::U8 && self.colors.is_srgb() && swap {
            return pixels.chunks_exact(4).flat_map(|px| [px[2], px[1], px[0], px[3]]).collect();
        }
        let float = |v: f32, channel: usize| match (model, channel) {
            (_, 9) => unit_to_16bit(v),
            (Model::Cmyk, _) | (Model::Lab, 0) => unit_to_16bit(v / 100.0),
            (Model::Lab, _) => unit_to_16bit((v + 128.0) / 255.0),
            _ => unit_to_16bit(v),
        };
        let channels = model.channels();
        let bytes = self.pixel_size() / (channels + 1);
        let read = |px: &[u8], channel: usize, role: usize| -> u16 {
            let at = &px[channel * bytes..];
            match self.depth {
                Depth::U8 => wide(at[0]),
                Depth::U16 => u16::from_le_bytes([at[0], at[1]]),
                Depth::F16 => float(half_to_f32(u16::from_le_bytes([at[0], at[1]])), role),
                Depth::F32 => float(f32::from_le_bytes([at[0], at[1], at[2], at[3]]), role),
            }
        };
        let count = pixels.len() / self.pixel_size();
        let (mut color, mut alpha) = (Vec::with_capacity(count * channels), Vec::with_capacity(count));
        for px in pixels.chunks_exact(self.pixel_size()) {
            color.extend((0..channels).map(|c| read(px, if swap { 2 - c } else { c }, c)));
            alpha.push(read(px, channels, 9));
        }
        // XYZ goes up to 2 there, except in 32 bits.
        if model == Model::Xyz && (integer || matches!(self.depth, Depth::F16)) {
            color.iter_mut().for_each(|v| *v = v.saturating_mul(2));
        }
        self.colors.to_rgba8(&color, &alpha)
    }
}

pub fn color_label(index: i32) -> Option<LayerColorLabel> {
    // Krita and GIMP: blue, green, yellow, orange, brown, red, purple, grey
    let name = ["blue", "green", "yellow", "orange", "orange", "red", "purple", "gray"].get(index.checked_sub(1)? as usize)?;
    serde_json::from_value(serde_json::json!(name)).ok()
}

fn params(config: &[u8]) -> HashMap<String, String> {
    let text = xml::text(config);
    let Ok(doc) = xml::parse(&text) else { return HashMap::new() };
    let params = doc.descendants().filter(|n| n.has_tag_name_ignoring_ns("param"));
    params.filter_map(|p| Some((p.attribute("name")?.to_string(), p.text().unwrap_or_default().trim().to_string()))).collect()
}

/// `<color><sRGB r="" g="" b=""/></color>`
fn solid_color(xml_text: &str) -> Option<[u8; 3]> {
    let doc = xml::parse(xml_text).ok()?;
    let part = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    doc.descendants().find_map(|n| {
        let get = |name| xml::number(n, name);
        match n.tag_name().name() {
            "sRGB" | "RGB" => Some([part(get("r")?), part(get("g")?), part(get("b")?)]),
            "Gray" => Some([part(get("g")?); 3]),
            _ => None,
        }
    })
}

/// The correction layer that does what a filter of Krita does, and whether it does it exactly.
fn adjustment(filter: &str, params: &HashMap<String, String>) -> Option<(serde_json::Value, bool)> {
    let number = |name: &str| params.get(name).and_then(|v| v.parse::<f64>().ok());
    let get = |name: &str| number(name).unwrap_or(0.0);
    Some(match filter {
        "invert" => (serde_json::json!({ "type": "reverse-gradient" }), true),
        "desaturate" => (
            serde_json::json!({ "type": "hue-saturation", "hue": 0, "saturation": -100, "luminosity": 0 }),
            get("type") == 0.0,
        ),
        "hsvadjustment" if params.get("colorize").is_none_or(|c| c != "true") => (
            serde_json::json!({
                "type": "hue-saturation", "hue": get("h"), "saturation": get("s"), "luminosity": get("v"),
            }),
            false,
        ),
        "posterize" => (serde_json::json!({ "type": "posterization", "levels": (get("steps") + 1.0).clamp(2.0, 32.0) }), true),
        "threshold" => (serde_json::json!({ "type": "binarization", "threshold": get("threshold") }), false),
        "levels" => {
            if params.get("mode").is_some_and(|m| m == "channels") {
                return None;
            }
            let new: Vec<f64> = params.get("lightness")?.split(';').filter_map(|v| v.parse().ok()).collect();
            let [black, white, gamma, out_black, out_white] = <[f64; 5]>::try_from(new).ok()?;
            (
                serde_json::json!({
                    "type": "levels", "blackPoint": black * 255.0, "whitePoint": white * 255.0, "gamma": gamma,
                    "outputMin": out_black * 255.0, "outputMax": out_white * 255.0, "channel": "rgb",
                }),
                false,
            )
        }
        "perchannel" => {
            let mut curves = serde_json::Map::new();
            for index in 0..get("nTransfers").clamp(0.0, 16.0) as usize {
                let points = curve_points(params.get(&format!("curve{index}"))?);
                if points.iter().all(|[x, y]| (x - y).abs() < 1e-3) {
                    continue;
                }
                let channel = *["rgb", "r", "g", "b"].get(index)?;
                let scaled: Vec<_> = points.iter().map(|p| p.map(|v| (v * 255.0).clamp(0.0, 255.0))).collect();
                curves.insert(channel.to_string(), serde_json::json!(scaled));
            }
            let exact = curves.is_empty();
            (serde_json::json!({ "type": "curves", "curves": curves }), exact)
        }
        "colorbalance" => {
            let triple = |part: &str| {
                [format!("cyan_red_{part}"), format!("magenta_green_{part}"), format!("yellow_blue_{part}")].map(|n| get(&n))
            };
            (
                serde_json::json!({
                    "type": "color-balance", "shadows": triple("shadows"), "midtones": triple("midtones"),
                    "highlights": triple("highlights"),
                    "preserveLuminosity": params.get("preserve_luminosity").is_some_and(|v| v == "true"),
                }),
                false,
            )
        }
        "gradientmap" => {
            let text = params.get("gradientXML")?;
            let doc = xml::parse(text).ok()?;
            let stops: Vec<_> = doc
                .descendants()
                .filter(|n| n.has_tag_name_ignoring_ns("stop"))
                .filter_map(|n| {
                    let source = &text[n.range()];
                    let [r, g, b] = solid_color(source)?;
                    Some(serde_json::json!({ "position": xml::number(n, "offset")?, "color": format!("#{r:02x}{g:02x}{b:02x}") }))
                })
                .collect();
            if stops.is_empty() {
                return None;
            }
            (serde_json::json!({ "type": "gradient-map", "stops": stops }), false)
        }
        _ => return None,
    })
}

fn curve_points(text: &str) -> Vec<[f64; 2]> {
    let points = text.split(';').filter_map(|p| {
        let mut parts = p.split(',').map(|v| v.trim().parse::<f64>().ok());
        Some([parts.next()??, parts.next()??])
    });
    points.collect()
}

/// Krita has over a hundred blend modes under these names.
pub fn blend_mode(op: &str) -> Blend {
    use Blend::*;
    match op {
        "normal" => Exact("normal"),
        "multiply" => Exact("multiply"),
        "screen" => Exact("screen"),
        "overlay" => Exact("overlay"),
        "darken" => Exact("darken"),
        "lighten" => Exact("lighten"),
        "dodge" => Exact("color-dodge"),
        "burn" => Exact("color-burn"),
        "hard_light" => Exact("hard-light"),
        "soft_light_svg" => Exact("soft-light"),
        "soft_light" => Near("soft-light"),
        "soft_light_pegtop_delphi" | "soft_light_ifs_illusions" => Near("soft-light"),
        "diff" => Exact("difference"),
        "exclusion" => Exact("exclusion"),
        "add" | "linear_dodge" => Exact("add-glow"),
        "linear_burn" => Exact("linear-burn"),
        "linear light" | "linear_light" => Exact("linear-light"),
        "vivid_light" => Exact("vivid-light"),
        "vivid_light_hdr" => Near("vivid-light"),
        "pin_light" => Exact("pin-light"),
        "hard_mix" | "hard_mix_photoshop" => Exact("hard-mix"),
        "hard_mix_softer_photoshop" | "hard_mix_hdr" => Near("hard-mix"),
        "divide" => Exact("divide"),
        "subtract" => Exact("subtract"),
        "darker color" => Exact("darker-color"),
        "lighter color" => Exact("lighter-color"),
        "hard overlay" | "hard_overlay" | "hard_overlay_hdr" => Near("overlay"),
        "color" => Exact("color"),
        "hue" => Exact("hue"),
        "saturation" => Exact("saturation"),
        "luminize" => Exact("luminosity"),
        _ if op.starts_with("color_hs") => Near("color"),
        _ if op.starts_with("hue_hs") => Near("hue"),
        _ if op.starts_with("saturation_hs") => Near("saturation"),
        "intensity" | "value" | "lightness" | "luminosity_sai" => Near("luminosity"),
        "addition_sai" => Near("add-glow"),
        "gamma_light" | "gamma_dark" | "gamma_illumination" | "super_light" | "tint" => Near("soft-light"),
        "easy dodge" => Near("color-dodge"),
        "easy burn" => Near("color-burn"),
        "grain_merge" => Near("linear-light"),
        "parallel" | "geometric_mean" | "allanon" => Near("multiply"),
        "additive_subtractive" | "equivalence" | "negation" | "arc_tangent" => Near("difference"),
        "modulo" | "divisive_modulo" | "inverse_subtract" | "grain_extract" => Near("subtract"),
        "reflect" | "glow" | "heat" | "freeze" => Near("color-dodge"),
        "flat_light" | "penumbra_a" | "penumbra_b" | "penumbra_c" | "penumbra_d" | "fog_lighten_ifs_illusions" => {
            Near("screen")
        }
        "fog_darken_ifs_illusions" | "shade_ifs_illusions" => Near("multiply"),
        _ => Unknown,
    }
}
