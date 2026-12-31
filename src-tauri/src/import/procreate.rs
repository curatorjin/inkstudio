//! Procreate for the iPad: a zip with an `NSKeyedArchiver` document and compressed tiles.

use super::pixels::{unpack_lzo, unpremultiply, Colors, Model, TileSink};
use super::tiff::turn;
use super::tree::{self, set_blend, Blend, Node};
use super::zip::Zip;
use super::{canvas_mask, check_canvas, damaged, document, new_layer, paper_layer, timeline, Imported, Notes};
use crate::doc_wire::{RawMask, RawTile};
use plist::{Dictionary, Value};
use rayon::prelude::*;
use std::collections::HashMap;
use std::io::Cursor;

/// Follows the references between the objects of the archive.
struct Archive {
    objects: Vec<Value>,
}

impl Archive {
    fn follow<'a>(&'a self, value: &'a Value) -> Option<&'a Value> {
        let value = match value {
            Value::Uid(uid) => self.objects.get(uid.get() as usize)?,
            value => value,
        };
        (value.as_string() != Some("$null")).then_some(value)
    }

    fn get<'a>(&'a self, from: &'a Dictionary, key: &str) -> Option<&'a Value> {
        self.follow(from.get(key)?)
    }

    fn dict<'a>(&'a self, from: &'a Dictionary, key: &str) -> Option<&'a Dictionary> {
        self.get(from, key)?.as_dictionary()
    }

    fn list<'a>(&'a self, from: &'a Dictionary, key: &str) -> Vec<&'a Dictionary> {
        let items = self.dict(from, key).and_then(|d| d.get("NS.objects")?.as_array());
        items.into_iter().flatten().filter_map(|v| self.follow(v)?.as_dictionary()).collect()
    }

    fn text<'a>(&'a self, from: &'a Dictionary, key: &str) -> Option<&'a str> {
        self.get(from, key)?.as_string()
    }

    fn number(&self, from: &Dictionary, key: &str) -> Option<f64> {
        let value = self.get(from, key)?;
        let whole = || value.as_signed_integer().map(|v| v as f64);
        value.as_real().or_else(whole).or_else(|| value.as_boolean().map(|b| f64::from(u8::from(b))))
    }

    fn flag(&self, from: &Dictionary, key: &str) -> bool {
        self.number(from, key).is_some_and(|v| v != 0.0)
    }

    fn data<'a>(&'a self, from: &'a Dictionary, key: &str) -> Option<&'a [u8]> {
        let value = self.get(from, key)?;
        value.as_data().or_else(|| value.as_dictionary()?.get("NS.data")?.as_data())
    }
}

pub fn parse(bytes: &[u8]) -> Result<Imported, String> {
    let zip = Zip::open(bytes)?;
    let mut plist = Value::from_reader(Cursor::new(zip.read("Document.archive")?)).map_err(|_| damaged())?;
    let top = plist.as_dictionary_mut().ok_or_else(damaged)?;
    let objects = top.remove("$objects").and_then(Value::into_array).ok_or_else(damaged)?;
    let archive = Archive { objects };
    let root = top.get("$top").and_then(|t| t.as_dictionary()?.get("root"));
    let root = root.and_then(|r| archive.follow(r)?.as_dictionary()).ok_or_else(damaged)?;

    let size = archive.text(root, "size").and_then(parse_size).ok_or_else(damaged)?;
    check_canvas(size.0, size.1)?;
    let tile = archive.number(root, "tileSize").unwrap_or(256.0) as usize;
    if !(16..=4096).contains(&tile) {
        return Err(damaged());
    }
    let icc = archive.dict(root, "colorProfile").and_then(|p| archive.data(p, "SiColorProfileArchiveICCDataKey"));
    let mut files: HashMap<&str, Vec<(usize, usize, &str)>> = HashMap::new();
    for name in zip.names() {
        let Some((folder, file)) = name.rsplit_once('/') else { continue };
        let Some((place, "chunk" | "lz4")) = file.rsplit_once('.') else { continue };
        let Some((x, y)) = place.split_once('~') else { continue };
        if let (Ok(x), Ok(y)) = (x.parse(), y.parse()) {
            files.entry(folder).or_default().push((x, y, name));
        }
    }
    // Of the turned canvas
    let orientation = match archive.number(root, "orientation").unwrap_or(1.0) as i64 {
        _ if archive.number(root, "featureSet") == Some(2.0) => 1,
        2 => 3,
        3 => 8,
        4 => 6,
        _ => 1,
    };
    let sideways = orientation >= 5;
    let (width, height) = if sideways { (size.1, size.0) } else { size };
    let mut reader = ProcreateReader {
        zip: &zip,
        archive: &archive,
        files,
        tile,
        size,
        width,
        height,
        orientation,
        flip: (archive.flag(root, "flippedHorizontally"), archive.flag(root, "flippedVertically")),
        colors: Colors::new(Model::Rgb, icc),
        notes: Notes::default(),
        next: 0,
    };
    let items = archive.list(root, "unwrappedLayers");
    let mut nodes = reader.nodes(&items, 0)?;
    if archive.flag(root, "reference3D") || items.iter().any(|l| archive.dict(l, "textureSet").is_some()) {
        reader.notes.file("model-3d");
    }

    let mut timeline_data = None;
    if let Some(animation) = archive.dict(root, "animation").filter(|a| archive.number(a, "animationMode").unwrap_or(0.0) > 0.0) {
        let foreground = usize::from(archive.flag(root, "isFirstItemAnimationForeground"));
        let background = usize::from(archive.flag(root, "isLastItemAnimationBackground"));
        let end = nodes.len().saturating_sub(background);
        let frames = foreground.min(end)..end;
        if nodes[frames.clone()].iter().any(|n| !n.children.is_empty() || n.layer.clipped) {
            reader.notes.file("animation-groups");
        } else {
            let (mut cels, mut time) = (Vec::new(), 0);
            for index in frames.rev() {
                nodes[index].layer.visible = true;
                cels.push((time, nodes[index].layer.id.clone()));
                let held = items.get(index).and_then(|l| archive.number(l, "animationHeldLength")).unwrap_or(0.0);
                time += 1 + held.clamp(0.0, 1000.0) as usize;
            }
            timeline_data = timeline(archive.number(animation, "frameRate").unwrap_or(15.0), time, vec![(None, cels)]);
        }
    }
    if let Some(color) = archive.data(root, "backgroundColor").filter(|c| c.len() >= 12) {
        let part = |i: usize| super::pixels::unit_to_16bit(f32::from_le_bytes(color[i * 4..i * 4 + 4].try_into().unwrap_or_default()));
        let rgb = reader.colors.color(&[part(0), part(1), part(2)]);
        nodes.push(Node::new(paper_layer(rgb, !archive.flag(root, "backgroundHidden"))));
    }
    let dpi = archive.number(root, "SilicaDocumentArchiveDPIKey").unwrap_or(132.0);
    let notes = reader.notes.into_vec();
    let doc = document(width, height, dpi, tree::flatten(nodes, width, height));
    Ok(Imported { doc, notes, timeline: timeline_data })
}

/// `{2048, 1536}`
fn parse_size(text: &str) -> Option<(u32, u32)> {
    let (w, h) = text.trim_matches(['{', '}', ' ']).split_once(',')?;
    let number = |v: &str| v.trim().parse::<f64>().ok().filter(|v| (0.0..=1e6).contains(v)).map(|v| v as u32);
    Some((number(w)?, number(h)?))
}

struct ProcreateReader<'a> {
    zip: &'a Zip<'a>,
    archive: &'a Archive,
    files: HashMap<&'a str, Vec<(usize, usize, &'a str)>>,
    tile: usize,
    /// Of the stored pixels
    size: (u32, u32),
    width: u32,
    height: u32,
    /// As in TIFF and EXIF
    orientation: u16,
    flip: (bool, bool),
    colors: Colors,
    notes: Notes,
    next: usize,
}

impl ProcreateReader<'_> {
    fn nodes(&mut self, items: &[&Dictionary], depth: usize) -> Result<Vec<Node>, String> {
        let archive = self.archive;
        let mut nodes = Vec::new();
        for item in items {
            self.next += 1;
            let id = format!("procreate-{}", self.next);
            let name = archive.text(item, "name").unwrap_or_default();
            if item.contains_key("children") {
                let mut layer = new_layer(id, name, "folder");
                layer.visible = !archive.flag(item, "isHidden");
                layer.opacity = archive.number(item, "opacity").unwrap_or(1.0).clamp(0.0, 1.0) as f32;
                layer.locked = archive.flag(item, "isLocked");
                layer.collapsed = archive.flag(item, "isCollapsed");
                let children = if depth < 100 { self.nodes(&archive.list(item, "children"), depth + 1)? } else { Vec::new() };
                nodes.push(Node { layer, children, inherit_alpha: false, shows_alone: false });
                continue;
            }
            let mut layer = new_layer(id, name, "raster");
            layer.visible = !archive.flag(item, "hidden");
            layer.opacity = archive.number(item, "opacity").unwrap_or(1.0).clamp(0.0, 1.0) as f32;
            layer.locked = archive.flag(item, "locked");
            layer.alpha_locked = archive.flag(item, "preserve");
            layer.clipped = archive.flag(item, "clipped");
            // Newer keys hold modes that older versions of the app don't know.
            let modes = ["extendedBlend2", "extendedBlend", "blend"].map(|key| archive.number(item, key).map(|v| v as i64));
            let known = modes.iter().flatten().find(|m| blend_mode(**m).is_some()).copied();
            let first = modes.iter().flatten().next().copied().unwrap_or(0);
            let exact = known == Some(first);
            let mode = known.and_then(blend_mode).unwrap_or("normal");
            set_blend(&mut layer, &first.to_string(), if exact { Blend::Exact(mode) } else { Blend::Near(mode) }, &mut self.notes);
            match archive.text(item, "UUID").map(|uuid| self.tiles(uuid)) {
                Some(Ok(tiles)) => layer.tiles = tiles,
                _ => self.notes.layer("unreadable-layer", &layer.name),
            }
            if let Some(mask) = archive.dict(item, "mask") {
                match archive.text(mask, "UUID").map(|uuid| self.mask(uuid)) {
                    Some(Ok(mut raw)) => {
                        raw.enabled = !archive.flag(mask, "hidden");
                        layer.mask = Some(raw);
                    }
                    _ => self.notes.layer("unreadable-mask", &layer.name),
                }
            }
            if archive.dict(item, "text").is_some() {
                self.notes.layer("text-flattened", &layer.name);
            }
            nodes.push(Node::new(layer));
        }
        Ok(nodes)
    }

    /// The tiles of a layer or mask with their place on the canvas as it is stored.
    fn blocks<T: Send>(
        &self,
        uuid: &str,
        read: impl Fn(&[u8], usize, usize) -> Result<T, String> + Sync,
    ) -> Result<Vec<(i64, i64, usize, usize, T)>, String> {
        let (width, height) = (self.size.0 as usize, self.size.1 as usize);
        let files = self.files.get(uuid).map(Vec::as_slice).unwrap_or_default();
        let blocks = files.par_iter().filter(|(x, y, _)| x * self.tile < width && y * self.tile < height);
        blocks
            .map(|(x, y, name)| {
                let (left, top) = (x * self.tile, y * self.tile);
                // Tiles at the edge hold only what is on the canvas.
                let (w, h) = (self.tile.min(width - left), self.tile.min(height - top));
                let packed = self.zip.read(name)?;
                let max = self.tile * self.tile * 4;
                let data = if name.ends_with(".lz4") { unpack_apple_lz4(&packed, max)? } else { unpack_lzo(&packed, max)? };
                let value = read(&data, w, h)?;
                Ok((left as i64, top as i64, w, h, value))
            })
            .collect()
    }

    fn tiles(&self, uuid: &str) -> Result<Vec<RawTile>, String> {
        let blocks = self.blocks(uuid, |data, w, h| {
            let mut rgba = data.get(..w * h * 4).ok_or_else(damaged)?.to_vec();
            unpremultiply(&mut rgba);
            self.colors.convert_rgba8(&mut rgba);
            Ok(rgba)
        })?;
        let mut sink = TileSink::new(self.width, self.height);
        for (x, y, w, h, rgba) in blocks {
            let (x, y, w, h, rgba) = self.place(x, y, w, h, rgba);
            sink.put(x, y, w, h, &rgba);
        }
        Ok(sink.finish())
    }

    fn mask(&self, uuid: &str) -> Result<RawMask, String> {
        let blocks = self.blocks(uuid, |data, w, h| match data.len() / (w * h) {
            4.. => Ok(data[..w * h * 4].to_vec()),
            1.. => Ok(data[..w * h].iter().flat_map(|v| [*v, *v, *v, 255]).collect()),
            _ => Err(damaged()),
        })?;
        // Pieces that were never painted hide nothing.
        let mut gray = vec![255; self.width as usize * self.height as usize];
        for (x, y, w, h, rgba) in blocks {
            let (x, y, w, h, rgba) = self.place(x, y, w, h, rgba);
            for (row, line) in rgba.chunks_exact(w * 4).take(h).enumerate() {
                let at = (y as usize + row) * self.width as usize + x as usize;
                for (to, px) in gray[at..at + w].iter_mut().zip(line.chunks_exact(4)) {
                    *to = px[0];
                }
            }
        }
        Ok(canvas_mask(self.width, self.height, gray, 255))
    }

    /// Turns a block with the canvas. Rows are stored from the bottom up, then comes the rotation,
    /// and the flips are those of the turned canvas.
    fn place(&self, x: i64, y: i64, w: usize, h: usize, rgba: Vec<u8>) -> (i64, i64, usize, usize, Vec<u8>) {
        let size = (i64::from(self.size.0), i64::from(self.size.1));
        let rgba = turn(w as u32, h as u32, rgba, 4).2;
        let y = size.1 - y - h as i64;
        let (right, bottom) = (size.0 - x - w as i64, size.1 - y - h as i64);
        let (w, h, mut rgba) = turn(w as u32, h as u32, rgba, self.orientation);
        let (mut x, mut y) = match self.orientation {
            3 => (right, bottom),
            6 => (bottom, x),
            8 => (y, right),
            _ => (x, y),
        };
        if self.flip.0 {
            rgba = turn(w, h, rgba, 2).2;
            x = i64::from(self.width) - x - i64::from(w);
        }
        if self.flip.1 {
            rgba = turn(w, h, rgba, 4).2;
            y = i64::from(self.height) - y - i64::from(h);
        }
        (x, y, w as usize, h as usize, rgba)
    }
}

/// Apple's frames around LZ4: `bv41` packed, `bv4-` plain, `bv4$` the end. Later blocks may repeat
/// what is in earlier ones.
fn unpack_apple_lz4(mut data: &[u8], max: usize) -> Result<Vec<u8>, String> {
    let mut out: Vec<u8> = Vec::new();
    let number = |data: &[u8], at: usize| -> Result<usize, String> {
        let bytes = data.get(at..at + 4).ok_or_else(damaged)?;
        Ok(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize)
    };
    loop {
        let size = match data.get(..4).ok_or_else(damaged)? {
            b"bv4$" => return Ok(out),
            b"bv41" | b"bv4-" => number(data, 4)?,
            _ => return Err(damaged()),
        };
        if out.len() + size > max {
            return Err(damaged());
        }
        if data.starts_with(b"bv41") {
            let packed = number(data, 8)?;
            let block = data.get(12..12 + packed).ok_or_else(damaged)?;
            let part = lz4_flex::block::decompress_with_dict(block, size, &out).map_err(|_| damaged())?;
            out.extend(part);
            data = &data[12 + packed..];
        } else {
            out.extend_from_slice(data.get(8..8 + size).ok_or_else(damaged)?);
            data = &data[8 + size..];
        }
    }
}

fn blend_mode(mode: i64) -> Option<&'static str> {
    Some(match mode {
        0 => "normal",
        1 => "multiply",
        2 => "screen",
        3 => "add-glow",
        4 => "lighten",
        5 => "exclusion",
        6 => "difference",
        7 => "subtract",
        8 => "linear-burn",
        9 => "color-dodge",
        10 => "color-burn",
        11 => "overlay",
        12 => "hard-light",
        13 => "color",
        14 => "luminosity",
        15 => "hue",
        16 => "saturation",
        17 => "soft-light",
        19 => "darken",
        20 => "hard-mix",
        21 => "vivid-light",
        22 => "linear-light",
        23 => "pin-light",
        24 => "lighter-color",
        25 => "darker-color",
        26 => "divide",
        _ => return None,
    })
}
