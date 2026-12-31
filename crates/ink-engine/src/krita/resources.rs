//! Tip and pattern images of Krita brushes, kept at full size and shared by all strokes.

use super::brush::TipImage;
use super::qimage::Rgba;
use super::spec::KritaTip;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

/// Decoded pixels kept before the least recently used images go.
const MAX_BYTES: usize = 384 << 20;
const MAX_TIPS: usize = 256;

#[derive(Default)]
struct Registry {
    images: HashMap<String, (Arc<Rgba>, u64)>,
    /// Tip images prepared with their adjustments and scaled copies.
    tips: HashMap<String, (Arc<TipImage>, u64)>,
    bytes: usize,
    clock: u64,
}

fn registry() -> &'static Mutex<Registry> {
    static R: OnceLock<Mutex<Registry>> = OnceLock::new();
    R.get_or_init(Mutex::default)
}

/// Stores an image (straight RGBA8). Returns the keys that had to go.
pub fn insert(hash: &str, w: usize, h: usize, rgba: &[u8]) -> Vec<String> {
    let Some(image) = Rgba::from_bytes(w, h, rgba) else { return Vec::new() };
    let mut r = registry().lock();
    r.clock += 1;
    let now = r.clock;
    r.bytes += rgba.len();
    if let Some((old, _)) = r.images.insert(hash.to_string(), (Arc::new(image), now)) {
        r.bytes -= old.px.len() * 4;
    }
    let mut gone = Vec::new();
    while r.bytes > MAX_BYTES && r.images.len() > 1 {
        let Some(key) = r.images.iter().min_by_key(|(_, v)| v.1).map(|(k, _)| k.clone()) else { break };
        if let Some((old, _)) = r.images.remove(&key) {
            r.bytes -= old.px.len() * 4;
        }
        r.tips.retain(|k, _| !k.starts_with(&key));
        gone.push(key);
    }
    gone
}

pub fn contains(hash: &str) -> bool {
    registry().lock().images.contains_key(hash)
}

pub fn image(hash: &str) -> Option<Arc<Rgba>> {
    let mut r = registry().lock();
    r.clock += 1;
    let now = r.clock;
    r.images.get_mut(hash).map(|v| {
        v.1 = now;
        Arc::clone(&v.0)
    })
}

/// The images of `tip`, ready to paint with; `None` while one of them is missing.
pub fn tip_images(tip: &KritaTip) -> Option<Vec<Arc<TipImage>>> {
    tip.images
        .iter()
        .map(|hash| {
            let key = format!(
                "{hash}|{}|{}|{}|{}|{}",
                tip.application, tip.auto_mid_point, tip.mid_point, tip.brightness, tip.contrast
            );
            {
                let mut r = registry().lock();
                r.clock += 1;
                let now = r.clock;
                if let Some(v) = r.tips.get_mut(&key) {
                    v.1 = now;
                    return Some(Arc::clone(&v.0));
                }
            }
            let ready = Arc::new(TipImage::new(&*image(hash)?, tip));
            let mut r = registry().lock();
            let now = r.clock;
            r.tips.insert(key, (Arc::clone(&ready), now));
            while r.tips.len() > MAX_TIPS {
                let Some(old) = r.tips.iter().min_by_key(|(_, v)| v.1).map(|(k, _)| k.clone()) else { break };
                r.tips.remove(&old);
            }
            Some(ready)
        })
        .collect()
}
