//! Krita brushes: a port of Krita's pixel and color smudge brush engines (GPL-3.0-or-later,
//! Krita 5.3), so imported presets paint the way they do in Krita. Runs on the CPU in both
//! rendering modes. Other brushes never come here.

pub mod brush;
pub mod composite;
pub mod curve;
pub mod dab;
pub mod info;
pub mod mask;
pub mod qimage;
pub mod resources;
pub mod smudge;
pub mod spec;
pub mod stroke;
pub mod texture;

pub use spec::KritaBrushSpec;
pub use stroke::KritaStroke;

use crate::brush::NativeBrushConfig;
use crate::stroke::{polyline_to_bezier_segments, StrokePoint};
use crate::tiles::{TileCoord, TILE_SIZE};
use std::collections::HashMap;

/// Tiles of a straight RGBA8 picture.
pub fn cut_tiles(px: &[u8], w: usize, h: usize) -> HashMap<TileCoord, Vec<u8>> {
    let ts = TILE_SIZE as usize;
    let mut out = HashMap::new();
    for ty in 0..h.div_ceil(ts) {
        for tx in 0..w.div_ceil(ts) {
            let mut t = vec![0u8; ts * ts * 4];
            let n = ts.min(w - tx * ts) * 4;
            for y in 0..ts.min(h - ty * ts) {
                let from = ((ty * ts + y) * w + tx * ts) * 4;
                t[y * ts * 4..][..n].copy_from_slice(&px[from..from + n]);
            }
            out.insert(TileCoord::new(tx as i32, ty as i32), t);
        }
    }
    out
}

/// Paints a whole stroke for previews. `read` gives the layer's tiles before it.
/// `None` when the brush is not a Krita brush or its pictures are missing.
pub fn paint_points(
    brush: &NativeBrushConfig,
    points: &[StrokePoint],
    seed: u64,
    w: u32,
    h: u32,
    read: impl Fn(TileCoord) -> Option<Vec<u8>>,
) -> Option<Vec<(TileCoord, Vec<u8>)>> {
    let target = crate::cpu::stroke::CpuStrokeTarget::Raster;
    let mut s = KritaStroke::new(brush, target, false, false, None, 255, w, h, &[], seed)?;
    let start = points.first()?.timestamp_ms;
    let mut pen = vec![stroke::pen_point(&points[0], start)];
    for seg in &polyline_to_bezier_segments(points, 0.0) {
        stroke::flatten(seg, start, &mut pen);
    }
    stroke::shape_line(brush, &mut pen);
    let mut touched = s.stamp(&pen, &read);
    touched.extend(s.finish(&read));
    for c in touched {
        s.set_base_rgba(c, read(c));
    }
    Some(s.commit_all_tiles())
}
