//! Brushes that lines on vector layers were drawn with.
//!
//! A line only holds the id of its brush (`vbrush:<sha-256>`), so it can be drawn again at any time,
//! also in a document from another computer. A brush is stored as JSON: its settings without the
//! color, size and opacity (every line has its own) and the ids of its pictures, which are PNG files
//! in the same store, see [`AssetStore`].

use super::asset_store::AssetStore;
use crate::brush::{BrushTextureKind, NativeBrushConfig};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

pub(crate) const PREFIX: &str = "vbrush:";
const MAX_ASSET_BYTES: usize = 32 * 1024 * 1024;
/// Pictures of brushes that were selected lately and could be drawn with on a vector layer.
const MAX_RECENT_TEXTURE_BYTES: usize = 128 * 1024 * 1024;

static STORE: LazyLock<AssetStore> =
    LazyLock::new(|| AssetStore::new(PREFIX, "vector_brushes", MAX_ASSET_BYTES, 64 * 1024 * 1024));
static BRUSHES: LazyLock<Mutex<HashMap<String, Arc<VectorBrush>>>> = LazyLock::new(Mutex::default);
static RECENT: LazyLock<Mutex<RecentTextures>> = LazyLock::new(Mutex::default);

#[derive(Default)]
struct RecentTextures {
    /// By the key the brush settings refer to: kind, PNG, last use.
    items: HashMap<String, (BrushTextureKind, Arc<Vec<u8>>, u64)>,
    clock: u64,
}

/// A stored brush with the color, size and opacity still to be filled in.
#[derive(Debug, Clone)]
pub struct VectorBrush {
    pub config: NativeBrushConfig,
    /// Its pictures: the key in `config` is also the id in the store.
    pub textures: Vec<(String, BrushTextureKind)>,
}

#[derive(Serialize, Deserialize)]
struct StoredBrush {
    config: Value,
    #[serde(default)]
    textures: BTreeMap<String, BrushTextureKind>,
}

pub fn set_cache_dir(dir: PathBuf) -> std::io::Result<()> {
    STORE.set_dir(dir)
}

/// Remembers a picture uploaded for a brush, in case a line on a vector layer is drawn with it.
pub fn remember_texture(key: &str, kind: BrushTextureKind, png: Vec<u8>) {
    if png.is_empty() || png.len() > MAX_ASSET_BYTES || key.starts_with(PREFIX) {
        return;
    }
    let mut recent = RECENT.lock();
    recent.clock += 1;
    let now = recent.clock;
    recent.items.insert(key.to_string(), (kind, Arc::new(png), now));
    while recent.items.len() > 1
        && recent.items.values().map(|t| t.1.len()).sum::<usize>() > MAX_RECENT_TEXTURE_BYTES
    {
        let oldest = recent.items.iter().min_by_key(|(_, t)| t.2).map(|(k, _)| k.clone());
        if let Some(oldest) = oldest {
            recent.items.remove(&oldest);
        }
    }
}

/// Replaces the keys of uploaded pictures with ids of stored ones.
fn store_textures(value: &mut Value, textures: &mut BTreeMap<String, BrushTextureKind>) {
    match value {
        Value::String(key) => {
            let found = {
                let mut recent = RECENT.lock();
                recent.clock += 1;
                let now = recent.clock;
                recent.items.get_mut(key.as_str()).map(|t| {
                    t.2 = now;
                    (t.0, Arc::clone(&t.1))
                })
            };
            let Some((kind, png)) = found else {
                return;
            };
            if let Ok(id) = STORE.insert_new(png.to_vec()) {
                textures.insert(id.clone(), kind);
                *key = id;
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|v| store_textures(v, textures)),
        Value::Object(map) => map.values_mut().for_each(|v| store_textures(v, textures)),
        _ => {}
    }
}

/// Stores the brush a line was just drawn with and returns its id.
pub fn store_brush(brush: &NativeBrushConfig) -> Result<String, String> {
    let mut brush = brush.clone();
    brush.fg_color = [0.0; 3];
    brush.size = 16.0;
    brush.opacity = 1.0;
    brush.preset_key = None;
    let mut config = serde_json::to_value(&brush).map_err(|e| format!("Brush not storable: {e}"))?;
    let mut textures = BTreeMap::new();
    store_textures(&mut config, &mut textures);
    let bytes = serde_json::to_vec(&StoredBrush { config, textures })
        .map_err(|e| format!("Brush not storable: {e}"))?;
    STORE.insert_new(bytes)
}

fn parse(id: &str) -> Option<StoredBrush> {
    serde_json::from_slice(&STORE.get(id)?).ok()
}

/// The brush of a line. `None` when this computer does not have it.
pub fn brush(id: &str) -> Option<Arc<VectorBrush>> {
    if let Some(known) = BRUSHES.lock().get(id) {
        return Some(Arc::clone(known));
    }
    let stored = parse(id)?;
    let brush = Arc::new(VectorBrush {
        config: serde_json::from_value(stored.config).ok()?,
        textures: stored.textures.into_iter().collect(),
    });
    let mut brushes = BRUSHES.lock();
    if brushes.len() >= 256 {
        brushes.clear();
    }
    brushes.insert(id.to_string(), Arc::clone(&brush));
    Some(brush)
}

/// A picture of a stored brush as `(width, height, RGBA8)`.
pub fn texture(id: &str) -> Option<(u32, u32, Vec<u8>)> {
    super::decode_png_rgba8(&STORE.get(id)?).ok()
}

/// Original bytes of a stored brush or picture.
pub fn asset(id: &str) -> Option<Arc<Vec<u8>>> {
    STORE.get(id)
}

/// Stores bytes that came from a file or another person. Their id must be their hash.
pub fn insert_asset(id: &str, bytes: Vec<u8>) -> Result<(), String> {
    let hash = STORE.insert_new(bytes)?;
    if hash == id { Ok(()) } else { Err(format!("Damaged brush file: {id}")) }
}

/// The brush itself and its pictures: everything another computer needs to draw with it.
pub fn asset_ids(brush_id: &str) -> Vec<String> {
    let Some(stored) = parse(brush_id) else {
        return Vec::new();
    };
    std::iter::once(brush_id.to_string()).chain(stored.textures.into_keys()).collect()
}

/// Stored files that the lines of a document need, without repeats.
pub(crate) fn referenced_ids<'a>(stroke_lists: impl Iterator<Item = &'a Value>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for stroke in stroke_lists.filter_map(Value::as_array).flatten() {
        let Some(id) = stroke.get("brushId").and_then(Value::as_str) else {
            continue;
        };
        if seen.insert(id.to_string()) {
            ids.extend(asset_ids(id));
        }
    }
    ids.sort();
    ids.dedup();
    ids
}

pub(crate) fn zip_path(id: &str) -> Option<String> {
    STORE.zip_path(id)
}

pub(crate) fn id_from_zip_path(path: &str) -> Option<String> {
    STORE.id_from_zip_path(path)
}

pub(crate) fn max_asset_bytes() -> usize {
    STORE.max_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::{CanvasColorMode, CanvasDimensions, Document, LayerNodeMeta, LayerType};
    use crate::io::ink_format::{parse_ink_document, serialize_ink_document};
    use serde_json::json;

    fn png(shade: u8) -> Vec<u8> {
        crate::io::encode_rgba8_to_png(4, 4, &[shade; 64]).unwrap()
    }

    fn textured(shade: u8) -> NativeBrushConfig {
        let key = format!("tip:test-{shade}");
        remember_texture(&key, BrushTextureKind::Tip, png(shade));
        NativeBrushConfig { tip_key: Some(key), grain: 0.4, ..Default::default() }
    }

    #[test]
    fn color_size_and_opacity_do_not_make_another_brush() {
        let brush = textured(10);
        let id = store_brush(&brush).unwrap();
        let other = NativeBrushConfig { size: 70.0, opacity: 0.3, fg_color: [1.0, 0.0, 0.5], ..brush.clone() };
        assert_eq!(store_brush(&other).unwrap(), id);
        assert_ne!(store_brush(&NativeBrushConfig { grain: 0.5, ..brush }).unwrap(), id);

        let stored = super::brush(&id).unwrap();
        assert_eq!(stored.config.grain, 0.4);
        assert_eq!(stored.textures.len(), 1);
        assert_eq!(stored.config.tip_key.as_deref(), Some(stored.textures[0].0.as_str()));
        assert_eq!(texture(&stored.textures[0].0).unwrap(), (4, 4, vec![10; 64]));
    }

    #[test]
    fn ink_files_embed_the_brushes_of_vector_lines() {
        let id = store_brush(&textured(20)).unwrap();
        let ids = asset_ids(&id);
        assert_eq!(ids.len(), 2);
        let mut doc = Document::new_blank(
            "doc-vbrush",
            "Brush",
            CanvasDimensions { width: 64, height: 64, ..Default::default() },
            CanvasColorMode::Color,
            "transparent",
            60.0,
            10,
        );
        let mut meta = LayerNodeMeta::new_raster("lines", "Lines");
        meta.layer_type = LayerType::Vector;
        meta.vector_strokes = Some(json!([{ "id": "a", "brushId": id }, { "id": "b", "brushId": id }]));
        doc.add_layer(meta, None, true, false);
        let saved = serialize_ink_document(&doc, 6, None).unwrap();
        ids.iter().for_each(|id| STORE.forget(id));
        BRUSHES.lock().remove(&id);
        assert!(super::brush(&id).is_none());
        parse_ink_document(&saved.bytes, "doc-vbrush-2", "Brush", 10).unwrap();
        assert!(super::brush(&id).is_some());
        assert!(ids.iter().all(|id| asset(id).is_some()));
    }

    #[test]
    fn a_file_must_match_its_id() {
        let id = format!("{PREFIX}{}", "0".repeat(64));
        assert!(insert_asset(&id, vec![1, 2, 3]).is_err());
        assert!(asset(&id).is_none());
    }
}
