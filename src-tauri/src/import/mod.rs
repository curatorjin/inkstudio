//! Reading the documents of other drawing programs and photo formats.
//!
//! Every reader gives a [`ParsedDocumentAssembled`] and the list of what Ink Studio could not take
//! over, so that the person who opens the file is told about it.

mod heif;
mod kra;
mod ora;
mod pixels;
mod procreate;
mod reader;
mod base64;
mod sai1;
mod sai2;
mod svg;
mod tiff;
mod tree;
mod vector_sai2;
mod xcf;
mod xml;
mod zip;

use crate::doc_wire::{AssembledLayer, ParsedDocumentAssembled, RawMask, MAX_CANVAS_DIM};
use serde::{Deserialize, Serialize};

/// Something of a file that is missing or looks different in Ink Studio.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportNote {
    /// Text of the note, see `src/utils/importNotes.ts`.
    pub code: String,
    /// Name of what is concerned in the program that wrote the file, such as a blend mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Names of the layers, at most [`MAX_NOTE_LAYERS`].
    #[serde(default)]
    pub layers: Vec<String>,
    /// How many layers there are.
    pub count: usize,
}

const MAX_NOTE_LAYERS: usize = 6;

#[derive(Default)]
pub struct Notes(Vec<ImportNote>);

impl Notes {
    /// The whole file is concerned.
    pub fn file(&mut self, code: &str) {
        self.entry(code, None);
    }

    pub fn layer(&mut self, code: &str, layer: &str) {
        self.detail(code, None, layer);
    }

    pub fn detail(&mut self, code: &str, detail: Option<&str>, layer: &str) {
        let note = self.entry(code, detail);
        note.count += 1;
        if note.layers.len() < MAX_NOTE_LAYERS {
            note.layers.push(layer.chars().take(60).collect());
        }
    }

    fn entry(&mut self, code: &str, detail: Option<&str>) -> &mut ImportNote {
        let known = self.0.iter().position(|n| n.code == code && n.detail.as_deref() == detail);
        let index = known.unwrap_or_else(|| {
            self.0.push(ImportNote {
                code: code.to_string(),
                detail: detail.map(str::to_string),
                layers: Vec::new(),
                count: 0,
            });
            self.0.len() - 1
        });
        &mut self.0[index]
    }

    pub fn append(&mut self, other: Notes) {
        for note in other.0 {
            let mine = self.entry(&note.code, note.detail.as_deref());
            mine.count += note.count;
            let room = MAX_NOTE_LAYERS - mine.layers.len();
            mine.layers.extend(note.layers.into_iter().take(room));
        }
    }

    pub fn into_vec(self) -> Vec<ImportNote> {
        self.0
    }
}

pub struct Imported {
    pub doc: ParsedDocumentAssembled,
    pub notes: Vec<ImportNote>,
    /// `AnimationTimeline` of the app, for files with frames.
    pub timeline: Option<serde_json::Value>,
}

impl Imported {
    /// A file with a single picture gives its layer the name of the file.
    pub fn name_picture(&mut self, file_name: &str) {
        let stem = file_name.rsplit(['/', '\\']).next().and_then(|n| n.rsplit_once('.')).map_or(file_name, |(stem, _)| stem);
        for layer in self.doc.layers.iter_mut().filter(|l| l.id == PICTURE_ID && !stem.trim().is_empty()) {
            layer.name = stem.trim().to_string();
        }
    }

    fn still(doc: ParsedDocumentAssembled, notes: Notes) -> Self {
        Self { doc, notes: notes.into_vec(), timeline: None }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Ora,
    Kra,
    Procreate,
    Xcf,
    Sai1,
    Sai2,
    Tiff,
    Heif,
}

impl Format {
    pub fn name(self) -> &'static str {
        match self {
            Format::Ora => "ora",
            Format::Kra => "kra",
            Format::Procreate => "procreate",
            Format::Xcf => "xcf",
            Format::Sai1 => "sai",
            Format::Sai2 => "sai2",
            Format::Tiff => "tiff",
            Format::Heif => "heif",
        }
    }
}

/// The layer of a file with a single picture
const PICTURE_ID: &str = "import-picture";

/// Raw photos look like TIFF, but the picture in them is only a small preview.
const RAW_PHOTOS: &[&str] = &["dng", "nef", "nrw", "cr2", "arw", "sr2", "srw", "pef", "erf", "3fr", "rw2", "raw"];

/// Extensions of the files that this module reads.
pub const EXTENSIONS: &[&str] = &[
    "ora", "kra", "krz", "procreate", "xcf", "sai", "sai2", "tif", "tiff", "heic", "heif", "hif", "avif",
];

fn extension(file_name: &str) -> String {
    let (_, extension) = file_name.rsplit_once('.').unwrap_or_default();
    extension.to_ascii_lowercase()
}

/// Finds out the format from the content, and from the name where the content doesn't tell.
/// `None` for everything that isn't read here.
pub fn detect(file_name: &str, bytes: &[u8]) -> Option<Format> {
    if bytes.starts_with(b"gimp xcf ") {
        return Some(Format::Xcf);
    }
    if bytes.starts_with(b"SAI-CANVAS") {
        return Some(Format::Sai2);
    }
    if [b"II*\0", b"MM\0*", b"II+\0", b"MM\0+"].iter().any(|magic| bytes.starts_with(*magic)) {
        return (!RAW_PHOTOS.contains(&extension(file_name).as_str())).then_some(Format::Tiff);
    }
    if heif::is_heif(bytes) {
        return Some(Format::Heif);
    }
    if bytes.starts_with(b"PK\x03\x04") {
        return zip::Zip::open(bytes).ok().and_then(|zip| {
            let mime = zip.read("mimetype").unwrap_or_default();
            let mime = String::from_utf8_lossy(&mime);
            match mime.trim() {
                "image/openraster" => Some(Format::Ora),
                "application/x-krita" => Some(Format::Kra),
                _ if zip.has("Document.archive") => Some(Format::Procreate),
                _ if zip.has("maindoc.xml") => Some(Format::Kra),
                _ if zip.has("stack.xml") => Some(Format::Ora),
                _ => None,
            }
        });
    }
    // SAI encrypts the whole file, so nothing but the name and a successful decryption tells.
    (extension(file_name) == "sai" && sai1::is_sai(bytes)).then_some(Format::Sai1)
}

pub fn parse(format: Format, bytes: &[u8]) -> Result<Imported, String> {
    match format {
        Format::Ora => ora::parse(bytes),
        Format::Kra => kra::parse(bytes),
        Format::Procreate => procreate::parse(bytes),
        Format::Xcf => xcf::parse(bytes),
        Format::Sai1 => sai1::parse(bytes),
        Format::Sai2 => sai2::parse(bytes),
        Format::Tiff => tiff::parse(bytes),
        Format::Heif => heif::parse(bytes),
    }
}

/// The whole file as one picture without its paper, for a layer of another document.
/// `None` if it has to be read some other way.
pub fn flat_picture(file_name: &str, bytes: &[u8]) -> Option<Result<(u32, u32, Vec<u8>), String>> {
    // Layers are named without the extension that SAI files are known by.
    let format = detect(file_name, bytes).or_else(|| sai1::is_sai(bytes).then_some(Format::Sai1))?;
    Some(parse(format, bytes).and_then(|mut imported| {
        imported.doc.layers.retain(|l| l.id != PAPER_ID);
        // Of a film, only the first frame
        let cels = imported.timeline.as_ref().and_then(|t| t.get("cels")?.as_object().cloned()).unwrap_or_default();
        let first = cels.get("0").cloned();
        for layer in &mut imported.doc.layers {
            let id = serde_json::Value::from(layer.id.as_str());
            if first.as_ref() != Some(&id) && cels.values().any(|cel| *cel == id) {
                layer.visible = false;
            }
        }
        let (doc, _) = crate::native_docs::hydrate_assembled_document(imported.doc, "import-layer", file_name, 1);
        let rgba = ink_engine::io::compositor_cpu::composite_document_full_rgba(&doc, None)?;
        Ok((doc.dimensions.width, doc.dimensions.height, rgba))
    }))
}

/// Why a file that no reader takes can't be opened. The app translates these texts.
pub fn refusal(file_name: &str, bytes: &[u8]) -> Option<String> {
    let extension = extension(file_name);
    if bytes.is_empty() {
        return Some("The file is empty.".to_string());
    }
    if bytes.starts_with(b"version https://git-lfs") {
        return Some("This is only a Git LFS link, not the picture itself. Download the file again.".to_string());
    }
    if EXTENSIONS.contains(&extension.as_str()) {
        return Some(format!(
            "This is not a real .{extension} file, or it is damaged. Its contents don't match the format."
        ));
    }
    let known = ["ink", "inkproj", "sora"].contains(&extension.as_str()) || bytes.starts_with(b"PK");
    (!known).then(|| "Ink Studio does not support this type of file.".to_string())
}

/// The paper that programs keep apart from the layers
const PAPER_ID: &str = "import-paper";

pub(crate) const DAMAGED: &str = "The file is damaged or incomplete.";

pub(crate) fn damaged() -> String {
    DAMAGED.to_string()
}

pub(crate) fn check_canvas(width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height == 0 {
        return Err(damaged());
    }
    if width > MAX_CANVAS_DIM || height > MAX_CANVAS_DIM {
        return Err(format!(
            "The canvas is too large: {width}×{height} px. Ink Studio opens up to {MAX_CANVAS_DIM} px on a side."
        ));
    }
    Ok(())
}

pub(crate) fn new_layer(id: String, name: &str, layer_type: &str) -> AssembledLayer {
    let name = name.trim();
    let fallback = if layer_type == "folder" { "Folder" } else { "Layer" };
    AssembledLayer {
        id,
        name: if name.is_empty() { fallback.to_string() } else { name.to_string() },
        layer_type: layer_type.to_string(),
        visible: true,
        opacity: 1.0,
        blend_mode: if layer_type == "folder" { "pass-through" } else { "normal" }.to_string(),
        locked: false,
        alpha_locked: false,
        clipped: false,
        collapsed: false,
        parent_id: None,
        solid_fill_hex: None,
        expression_color: None,
        mono_express_black: None,
        mono_express_white: None,
        layer_color_enabled: None,
        layer_color: None,
        layer_sub_color: None,
        tiles: Vec::new(),
        mask: None,
        comic_frames: None,
        text_data: None,
        adjustment_data: None,
        tone: None,
        color_label: None,
        is_reference: false,
        styles: None,
    }
}

/// A mask the size of the canvas.
pub(crate) fn canvas_mask(width: u32, height: u32, gray: Vec<u8>, outside: u8) -> RawMask {
    RawMask { enabled: true, linked: true, default_color: outside, left: 0, top: 0, width, height, gray }
}

pub(crate) fn document(width: u32, height: u32, dpi: f64, layers: Vec<AssembledLayer>) -> ParsedDocumentAssembled {
    let dpi = if dpi.is_finite() && (1.0..=9600.0).contains(&dpi) { dpi.round() as u32 } else { 72 };
    ParsedDocumentAssembled { width, height, dpi, color_mode: "color".to_string(), preview: None, layers, rulers: Default::default() }
}

/// The paper of programs that keep it apart from the layers.
pub(crate) fn paper_layer(rgb: [u8; 3], visible: bool) -> AssembledLayer {
    let mut paper = new_layer(PAPER_ID.to_string(), "Background", "raster");
    paper.solid_fill_hex = Some(format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2]));
    paper.visible = visible;
    paper.locked = true;
    paper
}

/// Text of a text layer that keeps the pixels of the file until it is edited.
pub(crate) struct TextInfo {
    pub text: String,
    pub font: Option<String>,
    pub size_px: f64,
    pub color: [u8; 3],
    pub bold: bool,
    pub italic: bool,
    pub align: &'static str,
    pub vertical: bool,
    pub x: f64,
    pub y: f64,
}

impl TextInfo {
    pub fn to_json(&self) -> serde_json::Value {
        let family = self.font.as_deref().map(|f| f.replace(['\'', '"'], "")).filter(|f| !f.trim().is_empty());
        let [r, g, b] = self.color;
        serde_json::json!({
            "text": self.text,
            "fontFamily": match family {
                Some(f) => format!("'{}', system-ui, sans-serif", f.trim()),
                None => "system-ui, sans-serif".to_string(),
            },
            "fontSize": (self.size_px.clamp(1.0, 5000.0) * 100.0).round() / 100.0,
            "bold": self.bold,
            "italic": self.italic,
            "align": self.align,
            "outline": false,
            "outlineColor": "#000000",
            "outlineWidth": 3,
            "color": format!("#{r:02x}{g:02x}{b:02x}"),
            "writingMode": if self.vertical { "vertical-rl" } else { "horizontal-tb" },
            "x": self.x.round(),
            "y": self.y.round(),
        })
    }
}

/// A timeline of one row: `cels` are the frames where another layer starts to show.
pub(crate) fn timeline(
    fps: f64,
    total_frames: usize,
    rows: Vec<(Option<String>, Vec<(usize, String)>)>,
) -> Option<serde_json::Value> {
    let row_json = |cels: &[(usize, String)]| -> serde_json::Value {
        cels.iter().map(|(frame, id)| (frame.to_string(), serde_json::json!(id))).collect::<serde_json::Map<_, _>>().into()
    };
    let mut rows = rows.into_iter().filter(|(_, cels)| !cels.is_empty());
    let (track, cels) = rows.next()?;
    let mut timeline = serde_json::json!({
        "fps": fps.clamp(1.0, 60.0).round(),
        "totalFrames": total_frames.max(1),
        "currentFrame": 0,
        "cels": row_json(&cels),
        "loop": true,
    });
    if let Some(track) = track {
        timeline["trackId"] = track.into();
    }
    let others: Vec<_> = rows
        .filter_map(|(track, cels)| Some(serde_json::json!({ "id": track?, "cels": row_json(&cels) })))
        .collect();
    if !others.is_empty() {
        timeline["otherTracks"] = others.into();
    }
    Some(timeline)
}

#[cfg(test)]
mod tests;

/// Reads a file and draws it, for `examples/import_inspect.rs` and the tests.
pub fn check(file_name: &str, bytes: &[u8]) -> Result<(u32, u32, Vec<u8>, String), String> {
    use std::fmt::Write;
    let format = detect(file_name, bytes).ok_or_else(|| refusal(file_name, bytes).unwrap_or_default())?;
    let imported = parse(format, bytes)?;
    let mut report = format!("format {} dpi {}\n", format.name(), imported.doc.dpi);
    for l in &imported.doc.layers {
        let _ = writeln!(
            report,
            "  {} {:?} in {:?} {}{}{}{} {:.2} {} tiles{}{}",
            l.id,
            l.name,
            l.parent_id.as_deref().unwrap_or("-"),
            l.layer_type,
            if l.visible { "" } else { " hidden" },
            if l.clipped { " clipped" } else { "" },
            if l.locked { " locked" } else { "" },
            l.opacity,
            l.tiles.len(),
            if l.mask.is_some() { " mask" } else { "" },
            if l.blend_mode == "normal" { String::new() } else { format!(" {}", l.blend_mode) },
        );
        for data in [&l.text_data, &l.adjustment_data].into_iter().flatten() {
            let _ = writeln!(report, "    {data}");
        }
    }
    for note in &imported.notes {
        let _ = writeln!(report, "  note {} {:?} ×{} {:?}", note.code, note.detail, note.count, note.layers);
    }
    if let Some(timeline) = &imported.timeline {
        let _ = writeln!(report, "  timeline {timeline}");
    }
    let (doc, _) = crate::native_docs::hydrate_assembled_document(imported.doc, "check", file_name, 1);
    let rgba = ink_engine::io::compositor_cpu::composite_document_full_rgba(&doc, None)?;
    Ok((doc.dimensions.width, doc.dimensions.height, rgba, report))
}
