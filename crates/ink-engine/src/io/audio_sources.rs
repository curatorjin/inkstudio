//! Sound files placed on the animation timeline, keyed by `audio:<sha-256 of the file>`.
//!
//! The timeline JSON only refers to a sound by its id, see [`AssetStore`].

use super::asset_store::AssetStore;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

pub const MAX_AUDIO_SOURCE_BYTES: usize = 200 * 1024 * 1024;

static STORE: LazyLock<AssetStore> =
    LazyLock::new(|| AssetStore::new("audio:", "audio", MAX_AUDIO_SOURCE_BYTES, 256 * 1024 * 1024));

pub(crate) fn zip_path(id: &str) -> Option<String> {
    STORE.zip_path(id)
}

pub(crate) fn id_from_zip_path(path: &str) -> Option<String> {
    STORE.id_from_zip_path(path)
}

/// Ids used by the timeline, including one that was switched off and is kept in its `parked` field.
pub(crate) fn referenced_ids(timeline: Option<&serde_json::Value>) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for tl in [timeline, timeline.and_then(|tl| tl.get("parked"))].into_iter().flatten() {
        for clip in tl.get("audioClips").and_then(|c| c.as_array()).into_iter().flatten() {
            if let Some(id) = clip.get("sourceId").and_then(|s| s.as_str()) {
                if !ids.iter().any(|known| known == id) {
                    ids.push(id.to_string());
                }
            }
        }
    }
    ids
}

/// Sets the cache folder and removes files that no document has used for a month.
pub fn set_audio_cache_dir(dir: PathBuf) -> std::io::Result<()> {
    STORE.set_dir(dir)
}

pub fn insert_audio_source(id: &str, bytes: Vec<u8>) -> Result<(), String> {
    STORE.insert(id, bytes)
}

pub fn audio_source(id: &str) -> Option<Arc<Vec<u8>>> {
    STORE.get(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::{CanvasColorMode, CanvasDimensions, Document};
    use crate::io::ink_format::{parse_ink_document, serialize_ink_document};
    use serde_json::json;
    use std::time::{Duration, SystemTime};

    fn id(digit: char) -> String {
        format!("audio:{}", digit.to_string().repeat(64))
    }

    fn forget(id: &str) {
        STORE.forget(id);
    }

    #[test]
    fn ink_files_embed_the_sounds_their_timeline_uses() {
        let (used, parked, unused) = (id('a'), id('b'), id('c'));
        for (i, id) in [&used, &parked, &unused].into_iter().enumerate() {
            insert_audio_source(id, vec![i as u8 + 1; 5000]).unwrap();
        }
        let mut doc = Document::from_layers(
            "doc-audio",
            "Audio",
            CanvasDimensions { width: 64, height: 64, ..Default::default() },
            CanvasColorMode::Color,
            vec![],
            None,
            10,
        );
        doc.animation_timeline = Some(json!({
            "audioClips": [{ "sourceId": used }, { "sourceId": used }, { "sourceId": "audio:../../x" }],
            "parked": { "audioClips": [{ "sourceId": parked }] },
        }));
        let saved = serialize_ink_document(&doc, 6, None).unwrap();
        let unused_path = zip_path(&unused).unwrap();
        assert!(!saved.bytes.windows(unused_path.len()).any(|w| w == unused_path.as_bytes()));
        for id in [&used, &parked] {
            forget(id);
        }

        let reopened = parse_ink_document(&saved.bytes, "doc-audio-2", "Audio", 10).unwrap();
        assert_eq!(reopened.animation_timeline, doc.animation_timeline);
        assert_eq!(*audio_source(&used).unwrap(), vec![1u8; 5000]);
        assert_eq!(*audio_source(&parked).unwrap(), vec![2u8; 5000]);
    }

    #[test]
    fn sounds_survive_a_restart_through_the_cache_folder() {
        let dir = std::env::temp_dir().join(format!("ink_audio_cache_{}", std::process::id()));
        set_audio_cache_dir(dir.clone()).unwrap();
        let id = id('d');
        insert_audio_source(&id, vec![7; 100]).unwrap();
        forget(&id);
        assert_eq!(*audio_source(&id).unwrap(), vec![7u8; 100]);

        forget(&id);
        let file = dir.join(format!("{}.bin", "d".repeat(64)));
        let old = SystemTime::now() - Duration::from_secs(31 * 24 * 60 * 60);
        std::fs::File::options().write(true).open(&file).unwrap().set_modified(old).unwrap();
        set_audio_cache_dir(dir.clone()).unwrap();
        assert!(audio_source(&id).is_none());

        STORE.forget_dir();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_ids_that_are_not_a_hash() {
        for bad in ["", "audio:", "audio:../../evil", "user:abc", &id('G')] {
            assert!(insert_audio_source(bad, vec![1]).is_err());
            assert!(audio_source(bad).is_none());
        }
        assert_eq!(id_from_zip_path("audio/../x.bin"), None);
        assert_eq!(id_from_zip_path(&zip_path(&id('e')).unwrap()), Some(id('e')));
    }
}
