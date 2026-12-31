//! Procreate brushes. Procreate is closed, so this is written from its handbook and from what its
//! own brush previews show (see `docs/brushes-procreate.md`). Runs on the CPU in both rendering
//! modes. Other brushes never come here.

pub mod dab;
pub mod image;
pub mod paint;
pub mod spec;
pub mod stroke;

pub use spec::ProcreateBrushSpec;
pub use stroke::ProcreateStroke;

use crate::brush::NativeBrushConfig;
use crate::krita::stroke::{flatten, pen_point};
use crate::stroke::{polyline_to_bezier_segments, StrokePoint};
use crate::tiles::TileCoord;

/// Paints a whole stroke for previews. `read` gives the layer's tiles before it.
/// `None` when the brush is not a Procreate brush or its pictures are missing.
pub fn paint_points(
    brush: &NativeBrushConfig,
    points: &[StrokePoint],
    seed: u64,
    w: u32,
    h: u32,
    read: impl Fn(TileCoord) -> Option<Vec<u8>>,
) -> Option<Vec<(TileCoord, Vec<u8>)>> {
    let target = crate::cpu::stroke::CpuStrokeTarget::Raster;
    let mut s = ProcreateStroke::new(brush, target, false, false, None, 255, w, h, &[], seed)?;
    let start = points.first()?.timestamp_ms;
    let mut pen = vec![pen_point(&points[0], start)];
    for seg in &polyline_to_bezier_segments(points, 0.0) {
        flatten(seg, start, &mut pen);
    }
    crate::krita::stroke::shape_line(brush, &mut pen);
    s.set_length(&pen);
    let mut touched = s.stamp(&pen, &read);
    touched.extend(s.finish(&read));
    for c in touched {
        s.set_base_rgba(c, read(c));
    }
    Some(s.commit_all_tiles())
}

#[cfg(test)]
mod tests;
