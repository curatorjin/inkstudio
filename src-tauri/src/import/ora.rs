//! OpenRaster, the exchange format of MyPaint, GIMP, Krita, Pinta and others.

use super::pixels::TileSink;
use super::tree::{self, set_blend, Blend, Node};
use super::zip::Zip;
use super::{check_canvas, document, new_layer, svg, xml, Imported, Notes};

pub fn parse(bytes: &[u8]) -> Result<Imported, String> {
    let zip = Zip::open(bytes)?;
    let text = xml::text(&zip.read("stack.xml")?);
    let stack = xml::parse(&text)?;
    let image = stack.root_element();
    let size = |name| xml::integer(image, name).unwrap_or(0).max(0) as u32;
    let (width, height) = (size("w"), size("h"));
    check_canvas(width, height)?;
    let mut reader = OraReader { zip, width, height, notes: Notes::default(), next: 0 };
    let nodes = match xml::child(image, "stack") {
        Some(stack) => reader.stack(stack, (0, 0), 0)?,
        None => Vec::new(),
    };
    let dpi = xml::number(image, "xres").unwrap_or(72.0);
    Ok(Imported::still(document(width, height, dpi, tree::flatten(nodes, width, height)), reader.notes))
}

struct OraReader<'a> {
    zip: Zip<'a>,
    width: u32,
    height: u32,
    notes: Notes,
    next: usize,
}

impl OraReader<'_> {
    fn stack(&mut self, stack: roxmltree::Node, origin: (i32, i32), depth: usize) -> Result<Vec<Node>, String> {
        let mut nodes = Vec::new();
        for item in xml::elements(stack) {
            let kind = item.tag_name().name();
            if !matches!(kind, "stack" | "layer" | "text") || depth > 100 {
                continue;
            }
            self.next += 1;
            let folder = kind == "stack";
            let mut layer = new_layer(
                format!("ora-{}", self.next),
                item.attribute("name").unwrap_or_default(),
                if folder { "folder" } else { "raster" },
            );
            layer.visible = item.attribute("visibility") != Some("hidden");
            layer.opacity = xml::number(item, "opacity").unwrap_or(1.0).clamp(0.0, 1.0) as f32;
            layer.locked = xml::flag(item, "edit-locked");
            let op = item.attribute("composite-op").unwrap_or("svg:src-over");
            let inherit_alpha = op == "svg:src-atop";
            set_blend(&mut layer, op, blend_mode(op), &mut self.notes);
            let isolated = item.attribute("isolation") == Some("isolate");
            if folder && !isolated && layer.opacity > 0.999 && layer.blend_mode == "normal" {
                layer.blend_mode = "pass-through".to_string();
            }
            let at = |name| xml::integer(item, name).unwrap_or(0);
            let (x, y) = (origin.0.saturating_add(at("x")), origin.1.saturating_add(at("y")));
            let mut children = Vec::new();
            match (kind, item.attribute("src")) {
                ("stack", _) => children = self.stack(item, (x, y), depth + 1)?,
                ("layer", Some(src)) => match self.pixels(src) {
                    Some((w, h, rgba)) => {
                        let mut sink = TileSink::new(self.width, self.height);
                        sink.put(x.into(), y.into(), w as usize, h as usize, &rgba);
                        layer.tiles = sink.finish();
                        if x < 0 || y < 0 || x as i64 + i64::from(w) > i64::from(self.width) || y as i64 + i64::from(h) > i64::from(self.height) {
                            self.notes.layer("cropped", &layer.name);
                        }
                    }
                    None => self.notes.layer("unreadable-layer", &layer.name),
                },
                _ => self.notes.layer("unreadable-layer", &layer.name),
            }
            nodes.push(Node { layer, children, inherit_alpha, shows_alone: false });
        }
        Ok(nodes)
    }

    fn pixels(&self, src: &str) -> Option<(u32, u32, Vec<u8>)> {
        let bytes = self.zip.read(src.trim_start_matches('/')).ok()?;
        if src.to_ascii_lowercase().ends_with(".svg") {
            return Some((self.width, self.height, svg::render(&xml::text(&bytes), self.width, self.height)?));
        }
        crate::wic_codec::decode_image_rgba8(&bytes).ok()
    }
}

fn blend_mode(op: &str) -> Blend {
    use Blend::*;
    if let Some(name) = op.strip_prefix("krita:") {
        return super::kra::blend_mode(name);
    }
    match op.trim_start_matches("svg:") {
        "src-over" | "src-atop" => Exact("normal"),
        "multiply" => Exact("multiply"),
        "screen" => Exact("screen"),
        "overlay" => Exact("overlay"),
        "darken" => Exact("darken"),
        "lighten" => Exact("lighten"),
        "color-dodge" => Exact("color-dodge"),
        "color-burn" => Exact("color-burn"),
        "hard-light" => Exact("hard-light"),
        "soft-light" => Exact("soft-light"),
        "difference" => Exact("difference"),
        "exclusion" => Exact("exclusion"),
        "color" => Exact("color"),
        "luminosity" => Exact("luminosity"),
        "hue" => Exact("hue"),
        "saturation" => Exact("saturation"),
        "plus" | "add" => Exact("add-glow"),
        _ => Unknown,
    }
}
