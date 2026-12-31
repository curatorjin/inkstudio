//! MyPaint brushes: a port of libmypaint, the engine MyPaint, GIMP and Krita paint them with.
//! Runs on the CPU in both rendering modes. Other brushes never come here.
//!
//! libmypaint - The MyPaint Brush Library
//! Copyright (C) 2008-2011 Martin Renold and contributors
//!
//! Permission to use, copy, modify, and/or distribute this software for any
//! purpose with or without fee is hereby granted, provided that the above
//! copyright notice and this permission notice appear in all copies.
//!
//! THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
//! WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
//! MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
//! ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
//! WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
//! ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
//! OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

pub mod brush;
pub mod color;
pub mod spec;
pub mod stroke;
pub mod surface;

pub use spec::MyPaintBrushSpec;
pub use stroke::MyPaintStroke;

use crate::brush::NativeBrushConfig;
use crate::krita::stroke::{flatten, pen_point};
use crate::stroke::{polyline_to_bezier_segments, StrokePoint};
use crate::tiles::TileCoord;

/// Paints a whole stroke for previews. `read` gives the layer's tiles before it.
/// `None` when the brush is not a MyPaint brush.
pub fn paint_points(
    brush: &NativeBrushConfig,
    points: &[StrokePoint],
    seed: u64,
    w: u32,
    h: u32,
    read: impl Fn(TileCoord) -> Option<Vec<u8>>,
) -> Option<Vec<(TileCoord, Vec<u8>)>> {
    let target = crate::cpu::stroke::CpuStrokeTarget::Raster;
    let mut s = MyPaintStroke::new(brush, target, false, false, None, 255, w, h, &[], seed)?;
    let start = points.first()?.timestamp_ms;
    let mut pen = vec![pen_point(&points[0], start)];
    for seg in &polyline_to_bezier_segments(points, 0.0) {
        flatten(seg, start, &mut pen);
    }
    crate::krita::stroke::shape_line(brush, &mut pen);
    s.stamp(&pen, &read);
    s.finish(&read);
    Some(s.commit_all_tiles())
}

#[cfg(test)]
mod tests;
