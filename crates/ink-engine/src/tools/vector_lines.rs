//! Lines of a vector layer as brush strokes: reading them from the layer, making one from what the
//! pen just drew, and cutting them with the eraser.
//!
//! A line keeps few knots, and the curve through them stays within a fraction of a pixel of what
//! was drawn. It also keeps the brush and the seed of its randomness, so painting it again gives
//! the same texture.

use crate::brush::{BrushTextureKind, NativeBrushConfig};
use crate::io::vector_brushes::{self, VectorBrush};
use crate::stroke::{polyline_to_bezier_segments, CubicBezierSegment, LineProfile, StrokePoint};
use crate::tiles::{parse_hex_rgba8, TileCoord, TILE_SIZE};
use crate::tools::{VectorStrokePath, VectorStrokePoint};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Handle {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LineKnot {
    pub x: f64,
    pub y: f64,
    pub pressure: f32,
    /// Thickness here, with `thick` already in it.
    pub width: f32,
    /// Thickness factor from editing. The brush itself only sees the width without it.
    pub thick: f32,
    /// Opacity factor from editing.
    pub alpha: f32,
    pub tilt_x: f32,
    pub tilt_y: f32,
    pub twist: f32,
    pub velocity: f64,
    pub timestamp: f64,
    pub corner: bool,
    pub handle_in: Option<Handle>,
    pub handle_out: Option<Handle>,
}

impl Default for LineKnot {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            pressure: 1.0,
            width: 1.0,
            thick: 1.0,
            alpha: 1.0,
            tilt_x: 0.0,
            tilt_y: 0.0,
            twist: 0.0,
            velocity: 0.0,
            timestamp: 0.0,
            corner: false,
            handle_in: None,
            handle_out: None,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LineData {
    id: String,
    knots: Vec<LineKnot>,
    color: String,
    base_width: f32,
    opacity: Option<f32>,
    closed: Option<bool>,
    curve_type: Option<String>,
    fill_color: Option<String>,
    deleted: Option<bool>,
    brush_id: Option<String>,
    seed: Option<String>,
    zoom: Option<f32>,
    arc_start: Option<f64>,
    arc_total: Option<f64>,
    reach: Option<f32>,
}

impl Default for LineData {
    fn default() -> Self {
        Self {
            id: String::new(),
            knots: Vec::new(),
            color: "#000000".into(),
            base_width: 1.0,
            opacity: None,
            closed: None,
            curve_type: None,
            fill_color: None,
            deleted: None,
            brush_id: None,
            seed: None,
            zoom: None,
            arc_start: None,
            arc_total: None,
            reach: None,
        }
    }
}

/// A line ready to be painted.
#[derive(Debug)]
pub struct VectorLine {
    pub id: String,
    pub brush: Option<Arc<VectorBrush>>,
    data: LineData,
    pub seed: u64,
    /// Sampled curve, close enough for lengths, bounds and hit tests.
    samples: Vec<Sample>,
}

#[derive(Debug, Clone, Copy)]
struct Sample {
    /// Knot index plus the way to the next one.
    at: f64,
    dist: f64,
    point: StrokePoint,
    thick: f32,
    alpha: f32,
}

fn stroke_point(k: &LineKnot) -> StrokePoint {
    StrokePoint {
        x: k.x,
        y: k.y,
        pressure: k.pressure,
        width: k.width / k.thick.max(0.01),
        tilt_x: k.tilt_x,
        tilt_y: k.tilt_y,
        twist: k.twist,
        velocity: k.velocity,
        timestamp_ms: k.timestamp,
        is_corner: k.corner,
    }
}

/// The curve between neighboring knots (one piece per knot, the last one closes the line).
fn segments(knots: &[LineKnot], closed: bool, bezier: bool) -> Vec<CubicBezierSegment> {
    let n = knots.len();
    if n < 2 {
        return Vec::new();
    }
    let pts: Vec<StrokePoint> = knots.iter().map(stroke_point).collect();
    if bezier {
        let count = if closed { n } else { n - 1 };
        return (0..count)
            .map(|i| {
                let (a, b) = (&knots[i], &knots[(i + 1) % n]);
                let c1 = a.handle_out.unwrap_or(Handle { x: a.x, y: a.y });
                let c2 = b.handle_in.unwrap_or(Handle { x: b.x, y: b.y });
                CubicBezierSegment::new(pts[i], c1.x, c1.y, c2.x, c2.y, pts[(i + 1) % n])
            })
            .collect();
    }
    if !closed || n < 3 {
        return polyline_to_bezier_segments(&pts, 0.0);
    }
    let mut around = Vec::with_capacity(n + 3);
    around.push(pts[n - 1]);
    around.extend_from_slice(&pts);
    around.push(pts[0]);
    around.push(pts[1]);
    let mut segs = polyline_to_bezier_segments(&around, 0.0);
    segs.pop();
    segs.remove(0);
    segs
}

fn hull_length(s: &CubicBezierSegment) -> f64 {
    (s.cp1x - s.p0.x).hypot(s.cp1y - s.p0.y)
        + (s.cp2x - s.cp1x).hypot(s.cp2y - s.cp1y)
        + (s.p3.x - s.cp2x).hypot(s.p3.y - s.cp2y)
}

fn sample_line(knots: &[LineKnot], closed: bool, bezier: bool) -> Vec<Sample> {
    let Some(first) = knots.first() else {
        return Vec::new();
    };
    let mut out = vec![Sample {
        at: 0.0,
        dist: 0.0,
        point: stroke_point(first),
        thick: first.thick,
        alpha: first.alpha,
    }];
    for (i, seg) in segments(knots, closed, bezier).iter().enumerate() {
        let (a, b) = (&knots[i], &knots[(i + 1) % knots.len()]);
        let steps = ((hull_length(seg) / 3.0).ceil() as usize).clamp(1, 512);
        for s in 1..=steps {
            let t = s as f64 / steps as f64;
            let mut point = seg.sample_point(t);
            point.is_corner = s == steps && b.corner;
            let last = out[out.len() - 1];
            let dist = last.dist + (point.x - last.point.x).hypot(point.y - last.point.y);
            let mix = |p: f32, q: f32| p + (q - p) * t as f32;
            out.push(Sample {
                at: i as f64 + t,
                dist,
                point,
                thick: mix(a.thick, b.thick),
                alpha: mix(a.alpha, b.alpha),
            });
        }
    }
    out
}

/// Paint of these brushes depends on what is already on the canvas.
fn reads_canvas(b: &NativeBrushConfig) -> bool {
    b.is_natural_paint_brush()
        || b.color_mixing
        || b.krita.as_ref().is_some_and(|k| k.smudge.is_some())
        || b.procreate.as_ref().is_some_and(|p| p.is_wet())
        || b.mypaint.is_some()
}

/// How far from its middle a line can paint, in units of its thickness.
fn reach_factor(b: &NativeBrushConfig) -> f32 {
    let d = &b.dynamics;
    let spray = b.spray.as_ref().filter(|s| s.enabled).map_or(0.0, |s| 1.0 + s.deviation.abs());
    let tilt = if b.use_tilt { b.tilt_scale.clamp(1.0, 4.0) } else { 1.0 };
    0.75 * b.thickness.max(1.0) * tilt * (1.0 + d.size_jitter.abs()) + 2.0 * d.scatter.abs() + spray
}

impl VectorLine {
    /// `None` for a deleted line and for data that is no line.
    pub fn parse(value: &Value) -> Option<Self> {
        let data = LineData::deserialize(value).ok()?;
        let bad = |k: &LineKnot| !(k.x.is_finite() && k.y.is_finite() && k.width.is_finite());
        if data.deleted == Some(true) || data.knots.is_empty() || data.knots.iter().any(bad) {
            return None;
        }
        let closed = data.closed.unwrap_or(false);
        let bezier = data.curve_type.as_deref() == Some("bezier");
        Some(Self {
            id: data.id.clone(),
            brush: data.brush_id.as_deref().and_then(vector_brushes::brush),
            seed: data.seed.as_deref().and_then(|s| u64::from_str_radix(s, 16).ok()).unwrap_or(1),
            samples: sample_line(&data.knots, closed, bezier),
            data,
        })
    }

    pub fn zoom(&self) -> f32 {
        self.data.zoom.unwrap_or(1.0)
    }

    pub fn color(&self) -> [u8; 4] {
        parse_hex_rgba8(&self.data.color).unwrap_or([0, 0, 0, 255])
    }

    pub fn opacity(&self) -> f32 {
        self.data.opacity.unwrap_or(1.0).clamp(0.0, 1.0)
    }

    pub fn is_closed(&self) -> bool {
        self.data.closed.unwrap_or(false)
    }

    pub fn is_bezier(&self) -> bool {
        self.data.curve_type.as_deref() == Some("bezier")
    }

    pub fn fill(&self) -> Option<&str> {
        self.data.fill_color.as_deref().filter(|c| self.is_closed() && !c.is_empty() && *c != "none")
    }

    pub fn reads_canvas(&self) -> bool {
        self.brush.as_ref().is_some_and(|b| reads_canvas(&b.config))
    }

    /// Share of the line for which `test` is true.
    pub(crate) fn share(&self, test: impl Fn(f64, f64) -> bool) -> f64 {
        let hits = self.samples.iter().filter(|s| test(s.point.x, s.point.y)).count();
        hits as f64 / self.samples.len().max(1) as f64
    }

    pub fn length(&self) -> f64 {
        self.samples.last().map_or(0.0, |s| s.dist)
    }

    /// The brush set up for this line and the points to move it along.
    pub fn stroke(&self) -> Option<(NativeBrushConfig, Vec<StrokePoint>)> {
        let mut config = self.brush.as_ref()?.config.clone();
        let c = self.color();
        config.fg_color = [c[0], c[1], c[2]].map(|v| f32::from(v) / 255.0);
        config.size = self.data.base_width.clamp(0.25, 4000.0);
        config.opacity = self.opacity();
        let edited = self.samples.iter().any(|s| s.thick != 1.0 || s.alpha != 1.0);
        if edited || self.data.arc_total.is_some() {
            config.line_profile = Some(Arc::new(LineProfile {
                start: self.data.arc_start.unwrap_or(0.0),
                total: self.data.arc_total,
                points: if edited {
                    self.samples.iter().map(|s| (s.dist, s.thick, s.alpha)).collect()
                } else {
                    Vec::new()
                },
            }));
        }
        Some((config, self.samples.iter().map(|s| s.point).collect()))
    }

    /// The curve as a polygon, for the fill.
    pub fn outline(&self) -> Vec<[f32; 2]> {
        self.samples.iter().map(|s| [s.point.x as f32, s.point.y as f32]).collect()
    }

    /// The line for [`super::vector::draw_plain_lines`].
    pub fn plain(&self) -> VectorStrokePath {
        VectorStrokePath {
            id: self.id.clone(),
            points: self
                .samples
                .iter()
                .map(|s| VectorStrokePoint {
                    x: s.point.x as f32,
                    y: s.point.y as f32,
                    pressure: s.point.pressure,
                    width: Some(s.point.width * s.thick),
                })
                .collect(),
            color: self.data.color.clone(),
            size: self.data.base_width,
            opacity: self.opacity(),
            hardness: 0.92,
            closed: false,
        }
    }

    fn reach_at(&self, s: &Sample) -> f64 {
        let width = (s.point.width * s.thick).max(self.data.base_width * s.thick * 0.5);
        let k = match &self.brush {
            Some(b) => {
                let wash = if b.config.wash().is_some() {
                    NativeBrushConfig { size: self.data.base_width, ..b.config.clone() }.wash_radius_px()
                } else {
                    0.0
                };
                width * reach_factor(&b.config) * self.data.reach.unwrap_or(1.0) + wash
            }
            None => width * 0.5,
        };
        f64::from(k) + 4.0
    }

    /// Tiles of a `w` × `h` canvas the line can paint on.
    pub fn tiles(&self, w: u32, h: u32) -> HashSet<TileCoord> {
        let mut out = HashSet::new();
        let size = TILE_SIZE as f64;
        let mut add = |x0: f64, y0: f64, x1: f64, y1: f64| {
            if x1 < 0.0 || y1 < 0.0 || x0 >= f64::from(w) || y0 >= f64::from(h) {
                return;
            }
            let clip = |v: f64, max: u32| (v.clamp(0.0, f64::from(max.max(1) - 1)) / size) as i32;
            for ty in clip(y0, h)..=clip(y1, h) {
                for tx in clip(x0, w)..=clip(x1, w) {
                    out.insert(TileCoord { tx, ty });
                }
            }
        };
        // The wash part is the same everywhere, so one costly look at the brush is enough.
        let Some(widest) = self.samples.iter().max_by(|a, b| {
            (a.point.width * a.thick).total_cmp(&(b.point.width * b.thick))
        }) else {
            return out;
        };
        let r = self.reach_at(widest);
        for s in &self.samples {
            let p = &s.point;
            add(p.x - r, p.y - r, p.x + r, p.y + r);
        }
        if self.fill().is_some() {
            let b = self.bounds();
            add(b[0], b[1], b[2], b[3]);
        }
        out
    }

    /// Box around the middle of the line.
    fn bounds(&self) -> [f64; 4] {
        self.samples.iter().fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |b, s| {
            [b[0].min(s.point.x), b[1].min(s.point.y), b[2].max(s.point.x), b[3].max(s.point.y)]
        })
    }
}

fn round(v: f64, digits: i32) -> f64 {
    let k = 10f64.powi(digits);
    (v * k).round() / k
}

fn knot_json(p: &StrokePoint, start_ms: f64) -> Value {
    let mut m = Map::new();
    let mut put = |key: &str, v: f64, digits: i32| {
        m.insert(key.to_string(), json!(round(v, digits)));
    };
    put("x", p.x, 2);
    put("y", p.y, 2);
    put("pressure", f64::from(p.pressure), 3);
    put("width", f64::from(p.width), 3);
    put("timestamp", p.timestamp_ms - start_ms, 1);
    for (key, v, digits) in [
        ("tiltX", f64::from(p.tilt_x), 1),
        ("tiltY", f64::from(p.tilt_y), 1),
        ("twist", f64::from(p.twist), 1),
        ("velocity", p.velocity, 3),
    ] {
        if round(v, digits) != 0.0 {
            put(key, v, digits);
        }
    }
    if p.is_corner {
        m.insert("corner".to_string(), json!(true));
    }
    Value::Object(m)
}

/// Picks the points a curve has to go through to stay on the drawn line.
fn fit(points: &[StrokePoint], brush: &NativeBrushConfig) -> Vec<StrokePoint> {
    let mut pts: Vec<StrokePoint> = Vec::with_capacity(points.len());
    for p in points {
        match pts.last_mut() {
            Some(last) if (p.x - last.x).hypot(p.y - last.y) < 0.05 => {
                last.is_corner |= p.is_corner;
            }
            _ => pts.push(*p),
        }
    }
    let n = pts.len();
    if n < 3 {
        return pts;
    }
    let tolerance = (f64::from(brush.size) * 0.015).clamp(0.3, 0.8);
    let timed = brush.krita.is_some() || brush.mypaint.is_some();
    let mut kept: Vec<usize> = (0..n).filter(|&i| i == 0 || i == n - 1 || pts[i].is_corner).collect();
    // Worst error of a stretch, as a share of what is allowed, and where it is.
    let worst = |a: usize, b: usize, seg: &CubicBezierSegment| -> (f64, usize) {
        const STEPS: usize = 24;
        let curve: Vec<StrokePoint> =
            (0..=STEPS).map(|s| seg.sample_point(s as f64 / STEPS as f64)).collect();
        let mut from = 0;
        let mut found = (0.0, a);
        for (i, p) in pts.iter().enumerate().take(b).skip(a + 1) {
            let mut best = (f64::MAX, from, 0.0);
            for s in from..STEPS {
                let (q, r) = (&curve[s], &curve[s + 1]);
                let (dx, dy) = (r.x - q.x, r.y - q.y);
                let t = (((p.x - q.x) * dx + (p.y - q.y) * dy) / (dx * dx + dy * dy).max(1e-12)).clamp(0.0, 1.0);
                let d = (p.x - q.x - dx * t).hypot(p.y - q.y - dy * t);
                if d < best.0 {
                    best = (d, s, t);
                }
            }
            from = best.1;
            let (q, r, t) = (&curve[best.1], &curve[best.1 + 1], best.2 as f32);
            let off = |v: f32, x: f32, y: f32, allowed: f32| f64::from((v - x - (y - x) * t).abs() / allowed);
            let mut err = (best.0 / tolerance)
                .max(off(p.width, q.width, r.width, (p.width * 0.03).max(0.15)))
                .max(off(p.pressure, q.pressure, r.pressure, 0.03))
                .max(off(p.tilt_x, q.tilt_x, r.tilt_x, 4.0))
                .max(off(p.tilt_y, q.tilt_y, r.tilt_y, 4.0))
                .max(off(p.velocity as f32, q.velocity as f32, r.velocity as f32, 0.4 + p.velocity as f32 * 0.4));
            if timed {
                let time = q.timestamp_ms + (r.timestamp_ms - q.timestamp_ms) * best.2;
                err = err.max((p.timestamp_ms - time).abs() / 12.0);
            }
            if err > found.0 {
                found = (err, i);
            }
        }
        found
    };
    for _ in 0..24 {
        let knots: Vec<StrokePoint> = kept.iter().map(|&i| pts[i]).collect();
        let mut more = Vec::new();
        for (w, seg) in kept.windows(2).zip(polyline_to_bezier_segments(&knots, 0.0)) {
            let (err, at) = worst(w[0], w[1], &seg);
            if err > 1.0 {
                more.push(at);
            }
        }
        if more.is_empty() {
            break;
        }
        kept.extend(more);
        kept.sort_unstable();
        kept.dedup();
    }
    kept.into_iter().map(|i| pts[i]).collect()
}

fn bounds_json(knots: &[Value]) -> Value {
    let mut b = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    for k in knots {
        let get = |key: &str| k.get(key).and_then(Value::as_f64).unwrap_or(0.0);
        let r = get("width") * 0.5;
        b = [b[0].min(get("x") - r), b[1].min(get("y") - r), b[2].max(get("x") + r), b[3].max(get("y") + r)];
    }
    json!({ "minX": b[0], "minY": b[1], "maxX": b[2], "maxY": b[3] })
}

/// Makes the line of a stroke that was just drawn.
pub fn line_from_stroke(
    id: String,
    layer_id: &str,
    points: &[StrokePoint],
    brush: &NativeBrushConfig,
    seed: u64,
    zoom: f32,
) -> Result<Value, String> {
    let start = points.first().ok_or("Empty stroke")?.timestamp_ms;
    let knots: Vec<Value> = fit(points, brush).iter().map(|p| knot_json(p, start)).collect();
    let [r, g, b] = brush.fg_color.map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8);
    let bounds = bounds_json(&knots);
    Ok(json!({
        "id": id,
        "layerId": layer_id,
        "tool": "brush",
        "knots": knots,
        "color": format!("#{r:02x}{g:02x}{b:02x}"),
        "baseWidth": round(f64::from(brush.size), 3),
        "opacity": round(f64::from(brush.opacity), 4),
        "bounds": bounds,
        "brushId": vector_brushes::store_brush(brush)?,
        "seed": format!("{seed:x}"),
        "zoom": round(f64::from(zoom), 4),
    }))
}

/// Pictures the brushes of `lines` need, without repeats.
pub(crate) fn needed_textures<'a>(
    lines: impl Iterator<Item = &'a VectorLine>,
) -> Vec<(String, BrushTextureKind)> {
    let mut seen = HashSet::new();
    lines
        .filter_map(|l| l.brush.as_ref())
        .flat_map(|b| b.textures.iter())
        .filter(|(id, _)| seen.insert(id.clone()))
        .cloned()
        .collect()
}

/// What the eraser takes away on a vector layer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VectorEraserMode {
    /// Only where the eraser passed.
    Portion,
    /// The touched stretch up to where the line crosses other lines.
    #[default]
    Intersection,
    /// Every touched line as a whole.
    Touch,
}

fn seg_distance(p: (f64, f64), a: (f64, f64), b: (f64, f64)) -> f64 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let t = (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / (dx * dx + dy * dy).max(1e-12)).clamp(0.0, 1.0);
    (p.0 - a.0 - dx * t).hypot(p.1 - a.1 - dy * t)
}

/// Where `a0 → a1` crosses `b0 → b1`, from 0 to 1 along `a`.
fn crossing(a0: &StrokePoint, a1: &StrokePoint, b0: &StrokePoint, b1: &StrokePoint) -> Option<f64> {
    let (rx, ry) = (a1.x - a0.x, a1.y - a0.y);
    let (sx, sy) = (b1.x - b0.x, b1.y - b0.y);
    let d = rx * sy - ry * sx;
    if d.abs() < 1e-12 {
        return None;
    }
    let (qx, qy) = (b0.x - a0.x, b0.y - a0.y);
    let t = (qx * sy - qy * sx) / d;
    let u = (qx * ry - qy * rx) / d;
    ((0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u)).then_some(t)
}

/// Every place where `line` crosses another line or itself.
fn crossings(line: &VectorLine, all: &[Option<VectorLine>]) -> Vec<f64> {
    let mut out = Vec::new();
    let me = line.bounds();
    let last = line.samples.len().saturating_sub(1);
    for other in all.iter().flatten() {
        let same = std::ptr::eq(other, line);
        let b = other.bounds();
        if b[0] > me[2] || b[2] < me[0] || b[1] > me[3] || b[3] < me[1] {
            continue;
        }
        for (i, a) in line.samples.windows(2).enumerate() {
            let (x0, x1) = (a[0].point.x.min(a[1].point.x), a[0].point.x.max(a[1].point.x));
            let (y0, y1) = (a[0].point.y.min(a[1].point.y), a[0].point.y.max(a[1].point.y));
            if b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0 {
                continue;
            }
            for (j, o) in other.samples.windows(2).enumerate() {
                if o[0].point.x.min(o[1].point.x) > x1
                    || o[0].point.x.max(o[1].point.x) < x0
                    || o[0].point.y.min(o[1].point.y) > y1
                    || o[0].point.y.max(o[1].point.y) < y0
                {
                    continue;
                }
                let neighbors = i.abs_diff(j) <= 1 || (line.is_closed() && i.abs_diff(j) + 2 >= last);
                if same && neighbors {
                    continue;
                }
                if let Some(t) = crossing(&a[0].point, &a[1].point, &o[0].point, &o[1].point) {
                    out.push(a[0].at + (a[1].at - a[0].at) * t);
                }
            }
        }
    }
    out.sort_by(f64::total_cmp);
    out
}

/// Stretches of `line` that the eraser touched.
fn touched(line: &VectorLine, eraser: &[(f64, f64, f64)], whole_width: bool) -> Vec<(f64, f64)> {
    let mut out: Vec<(f64, f64)> = Vec::new();
    let eb = eraser.iter().fold([f64::MAX, f64::MAX, f64::MIN, f64::MIN], |b, e| {
        [b[0].min(e.0 - e.2), b[1].min(e.1 - e.2), b[2].max(e.0 + e.2), b[3].max(e.1 + e.2)]
    });
    // Finer than the samples, so that thin lines are cut where the eraser ends.
    let mut fine: Vec<(f64, f64, f64, f64)> = Vec::new();
    for (i, s) in line.samples.iter().enumerate() {
        let r = f64::from(s.point.width * s.thick) * 0.5;
        if i > 0 {
            let p = &line.samples[i - 1];
            let steps = ((s.dist - p.dist) / 0.75).ceil().max(1.0) as usize;
            for k in 1..steps {
                let t = k as f64 / steps as f64;
                fine.push((
                    p.at + (s.at - p.at) * t,
                    p.point.x + (s.point.x - p.point.x) * t,
                    p.point.y + (s.point.y - p.point.y) * t,
                    r,
                ));
            }
        }
        fine.push((s.at, s.point.x, s.point.y, r));
    }
    let mut open: Option<(f64, f64)> = None;
    for &(at, x, y, r) in &fine {
        let pad = if whole_width { r } else { 0.0 };
        let near = x + pad >= eb[0] && x - pad <= eb[2] && y + pad >= eb[1] && y - pad <= eb[3];
        let hit = near
            && match eraser {
                [e] => (x - e.0).hypot(y - e.1) <= e.2 + pad,
                _ => eraser
                    .windows(2)
                    .any(|w| seg_distance((x, y), (w[0].0, w[0].1), (w[1].0, w[1].1)) <= w[0].2.max(w[1].2) + pad),
            };
        match (&mut open, hit) {
            (Some(o), true) => o.1 = at,
            (None, true) => open = Some((at, at)),
            (Some(o), false) => {
                out.push(*o);
                open = None;
            }
            (None, false) => {}
        }
    }
    out.extend(open);
    out
}

fn mix_knots(a: &Value, b: &Value, t: f64) -> Map<String, Value> {
    let (Some(a), Some(b)) = (a.as_object(), b.as_object()) else {
        return Map::new();
    };
    let mut out = Map::new();
    let whole = |key: &str| if matches!(key, "thick" | "alpha") { 1.0 } else { 0.0 };
    for key in a.keys().chain(b.keys()) {
        let num = |m: &Map<String, Value>| m.get(key).map_or(Some(whole(key)), Value::as_f64);
        if let (Some(p), Some(q)) = (num(a), num(b)) {
            out.insert(key.clone(), json!(round(p + (q - p) * t, 3)));
        }
    }
    out
}

/// The part of a line between two places on it, as a line of its own.
fn piece(source: &Value, line: &VectorLine, from: f64, to: f64, id: String) -> Option<Value> {
    let knots = source.get("knots")?.as_array()?;
    let n = knots.len();
    let segs = segments(&line.data.knots, line.is_closed(), line.is_bezier());
    let dist_at = |at: f64| {
        let i = line.samples.partition_point(|s| s.at < at).clamp(1, line.samples.len() - 1);
        let (a, b) = (&line.samples[i - 1], &line.samples[i]);
        a.dist + (b.dist - a.dist) * ((at - a.at) / (b.at - a.at).max(1e-9)).clamp(0.0, 1.0)
    };
    let (d0, d1) = (dist_at(from), dist_at(to));
    if d1 - d0 < 0.75 {
        return None;
    }
    let knot_at = |at: f64| -> Map<String, Value> {
        let i = (at.floor() as usize).min(segs.len() - 1);
        let t = at - i as f64;
        let mut k = mix_knots(&knots[i], &knots[(i + 1) % n], t);
        let (x, y, _, _) = segs[i].eval_pos_tangent(t);
        k.insert("x".into(), json!(round(x, 3)));
        k.insert("y".into(), json!(round(y, 3)));
        k
    };
    let mut out: Vec<Value> = Vec::new();
    if line.is_bezier() {
        // Cut the curve itself: every stretch gets the handles of its part.
        let first = from.floor() as usize;
        let last = (to.ceil() as usize).min(segs.len()).max(first + 1);
        let mut begin = knot_at(from);
        for i in first..last {
            let s = &segs[i];
            let (t0, t1) = ((from - i as f64).clamp(0.0, 1.0), (to - i as f64).clamp(0.0, 1.0));
            let k = (t1 - t0) / 3.0;
            let (x0, y0, dx0, dy0) = s.eval_pos_tangent(t0);
            let (x1, y1, dx1, dy1) = s.eval_pos_tangent(t1);
            let handle = |x: f64, y: f64| json!({ "x": round(x, 3), "y": round(y, 3) });
            begin.insert("handleOut".into(), handle(x0 + dx0 * k, y0 + dy0 * k));
            out.push(Value::Object(begin));
            begin = if t1 >= 1.0 {
                let mut whole = knots[(i + 1) % n].as_object()?.clone();
                whole.remove("handleOut");
                whole
            } else {
                knot_at(to)
            };
            begin.insert("handleIn".into(), handle(x1 - dx1 * k, y1 - dy1 * k));
        }
        out.push(Value::Object(begin));
    } else {
        let inner = |at: f64| (at - at.round()).abs() > 1e-6;
        let first = from.ceil() as usize;
        let last = to.floor() as usize;
        if inner(from) {
            out.push(Value::Object(knot_at(from)));
            // One more knot keeps the shape next to the cut.
            let end = to.min(from.ceil());
            if end - from > 0.3 {
                out.push(Value::Object(knot_at((from + end) * 0.5)));
            }
        }
        for i in first..=last {
            out.push(knots[i % n].clone());
        }
        if inner(to) && last as f64 >= from {
            if to - to.floor() > 0.3 {
                out.push(Value::Object(knot_at((to + to.floor()) * 0.5)));
            }
            out.push(Value::Object(knot_at(to)));
        } else if inner(to) {
            out.push(Value::Object(knot_at(to)));
        }
    }
    if out.len() < 2 {
        return None;
    }
    let mut stroke = source.as_object()?.clone();
    stroke.insert("id".into(), json!(id));
    stroke.insert("bounds".into(), bounds_json(&out));
    stroke.insert("knots".into(), Value::Array(out));
    stroke.remove("closed");
    stroke.remove("fillColor");
    if line.brush.is_some() {
        let start = line.data.arc_start.unwrap_or(0.0) + d0;
        stroke.insert("arcStart".into(), json!(round(start, 2)));
        stroke.insert("arcTotal".into(), json!(round(line.data.arc_total.unwrap_or_else(|| line.length()), 2)));
    }
    Some(Value::Object(stroke))
}

/// The line after a transform. `is_affine`: the transform has the same scale everywhere.
pub(crate) fn moved_line(source: &Value, map: &dyn Fn(f64, f64) -> (f64, f64), is_affine: bool) -> Option<Value> {
    let line = VectorLine::parse(source)?;
    let mut knots = source.get("knots")?.as_array()?.clone();
    if !is_affine && !line.is_bezier() {
        // A warp bends also what is between the knots.
        let segs = segments(&line.data.knots, line.is_closed(), false);
        let n = knots.len();
        let mut dense = Vec::with_capacity(n * 2);
        for (i, knot) in knots.iter().enumerate() {
            dense.push(knot.clone());
            let Some(seg) = segs.get(i) else { continue };
            let parts = ((hull_length(seg) / 24.0).ceil() as usize).clamp(1, 64);
            for p in 1..parts {
                let t = p as f64 / parts as f64;
                let mut k = mix_knots(knot, &knots[(i + 1) % n], t);
                let (x, y, _, _) = seg.eval_pos_tangent(t);
                k.insert("x".into(), json!(x));
                k.insert("y".into(), json!(y));
                dense.push(Value::Object(k));
            }
        }
        knots = dense;
    }
    let num = |k: &Value, key: &str, missing: f64| k.get(key).and_then(Value::as_f64).unwrap_or(missing);
    // How the surroundings of a point change: where the axes point, and the scale.
    let around = |x: f64, y: f64| {
        let ((ax, ay), (bx, by)) = (map(x - 0.5, y), map(x + 0.5, y));
        let ((cx, cy), (dx, dy)) = (map(x, y - 0.5), map(x, y + 0.5));
        let axes = [bx - ax, by - ay, dx - cx, dy - cy];
        (axes, (axes[0] * axes[3] - axes[1] * axes[2]).abs().sqrt().max(1e-3))
    };
    let scales: Vec<f64> = knots.iter().map(|k| around(num(k, "x", 0.0), num(k, "y", 0.0)).1).collect();
    let mean = if is_affine { scales[0] } else { scales.iter().sum::<f64>() / scales.len() as f64 };
    for (k, scale) in knots.iter_mut().zip(&scales) {
        let scale = if is_affine { mean } else { *scale };
        let (x, y) = (num(k, "x", 0.0), num(k, "y", 0.0));
        let (axes, _) = around(x, y);
        let (tilt_x, tilt_y) = (num(k, "tiltX", 0.0), num(k, "tiltY", 0.0));
        let width = num(k, "width", 1.0) * scale;
        let thick = num(k, "thick", 1.0) * scale / mean;
        let object = k.as_object_mut()?;
        let (nx, ny) = map(x, y);
        object.insert("x".into(), json!(round(nx, 3)));
        object.insert("y".into(), json!(round(ny, 3)));
        object.insert("width".into(), json!(round(width, 3)));
        if (thick - 1.0).abs() > 1e-4 {
            object.insert("thick".into(), json!(round(thick, 4)));
        }
        if tilt_x != 0.0 || tilt_y != 0.0 {
            object.insert("tiltX".into(), json!(round((tilt_x * axes[0] + tilt_y * axes[2]) / scale, 1)));
            object.insert("tiltY".into(), json!(round((tilt_x * axes[1] + tilt_y * axes[3]) / scale, 1)));
        }
        for key in ["handleIn", "handleOut"] {
            if let Some(h) = object.get(key).filter(|h| h.is_object()).cloned() {
                let (hx, hy) = map(num(&h, "x", x), num(&h, "y", y));
                object.insert(key.into(), json!({ "x": round(hx, 3), "y": round(hy, 3) }));
            }
        }
    }
    let mut stroke = source.as_object()?.clone();
    stroke.insert("bounds".into(), bounds_json(&knots));
    stroke.insert("knots".into(), Value::Array(knots));
    stroke.insert("baseWidth".into(), json!(round(f64::from(line.data.base_width) * mean, 3)));
    if let Some(total) = line.data.arc_total {
        let length = VectorLine::parse(&Value::Object(stroke.clone()))?.length();
        let ratio = length / line.length().max(1e-6);
        stroke.insert("arcStart".into(), json!(round(line.data.arc_start.unwrap_or(0.0) * ratio, 2)));
        stroke.insert("arcTotal".into(), json!(round(total * ratio, 2)));
    }
    Some(Value::Object(stroke))
}

/// Joins the two ends that a cut leaves of a closed line.
fn join(mut tail: Value, head: &Value) -> Option<Value> {
    let mut more = head.get("knots")?.as_array()?.clone();
    let knots = tail.get_mut("knots")?.as_array_mut()?;
    // The first knot of the line is in both parts.
    if let Some(handle) = knots.pop()?.get("handleIn") {
        more.first_mut()?.as_object_mut()?.insert("handleIn".into(), handle.clone());
    }
    knots.extend(more);
    let bounds = bounds_json(knots);
    let map = tail.as_object_mut()?;
    map.insert("bounds".into(), bounds);
    map.remove("arcStart");
    map.remove("arcTotal");
    Some(tail)
}

/// Erases along `path` (`(x, y, radius)`). `None` when no line was touched.
pub fn erase_lines(
    strokes: &[Value],
    path: &[(f64, f64, f64)],
    mode: VectorEraserMode,
    mut new_id: impl FnMut() -> String,
) -> Option<Vec<Value>> {
    if path.is_empty() {
        return None;
    }
    let lines: Vec<Option<VectorLine>> = strokes.iter().map(VectorLine::parse).collect();
    let mut out = Vec::with_capacity(strokes.len());
    let mut changed = false;
    for (stroke, line) in strokes.iter().zip(&lines) {
        let Some(line) = line else {
            out.push(stroke.clone());
            continue;
        };
        let mut cuts = touched(line, path, mode != VectorEraserMode::Portion);
        if cuts.is_empty() {
            out.push(stroke.clone());
            continue;
        }
        changed = true;
        if mode == VectorEraserMode::Touch || line.samples.len() < 2 {
            continue;
        }
        let end = line.samples[line.samples.len() - 1].at;
        if mode == VectorEraserMode::Intersection {
            let marks = crossings(line, &lines);
            for c in &mut cuts {
                // A crossing right under the eraser does not hold it back.
                c.0 = marks.iter().copied().rfind(|m| *m < c.0).unwrap_or(0.0);
                c.1 = marks.iter().copied().find(|m| *m > c.1).unwrap_or(end);
            }
            if line.is_closed() && marks.len() > 1 {
                // Around the start of a closed line the stretch goes on at the other end.
                if cuts.iter().any(|c| c.0 == 0.0) {
                    cuts.push((marks[marks.len() - 1], end));
                }
                if cuts.iter().any(|c| c.1 == end) {
                    cuts.push((0.0, marks[0]));
                }
            }
        }
        cuts.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut parts = Vec::new();
        let mut from = 0.0;
        for c in cuts {
            if c.0 > from {
                parts.push((from, c.0));
            }
            from = f64::max(from, c.1);
        }
        if end > from {
            parts.push((from, end));
        }
        let around = line.is_closed()
            && parts.len() > 1
            && parts[0].0 == 0.0
            && parts[parts.len() - 1].1 == end;
        let mut pieces: Vec<Value> =
            parts.iter().filter_map(|p| piece(stroke, line, p.0, p.1, new_id())).collect();
        if around && pieces.len() == parts.len() {
            let head = pieces.remove(0);
            if let Some(joined) = pieces.pop().and_then(|tail| join(tail, &head)) {
                pieces.push(joined);
            }
        }
        out.extend(pieces);
    }
    changed.then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drawn() -> Vec<StrokePoint> {
        (0..240)
            .map(|i| {
                let t = f64::from(i) / 239.0;
                StrokePoint {
                    x: 40.0 + 600.0 * t,
                    y: 200.0 + 90.0 * (t * 9.0).sin(),
                    pressure: (0.2 + 0.8 * (t * 3.1).sin()) as f32,
                    width: (2.0 + 10.0 * (t * 3.1).sin()) as f32,
                    velocity: 1.0,
                    timestamp_ms: 1000.0 + f64::from(i) * 5.0,
                    ..Default::default()
                }
            })
            .collect()
    }

    fn line(points: &[StrokePoint], id: &str) -> Value {
        let brush = NativeBrushConfig { size: 12.0, ..Default::default() };
        line_from_stroke(id.into(), "l", points, &brush, 7, 1.0).unwrap()
    }

    fn straight(id: &str, a: (f64, f64), b: (f64, f64)) -> Value {
        let p = |(x, y): (f64, f64)| StrokePoint { x, y, pressure: 1.0, width: 4.0, ..Default::default() };
        line(&[p(a), p(b)], id)
    }

    fn ids() -> impl FnMut() -> String {
        let mut n = 0;
        move || {
            n += 1;
            format!("new{n}")
        }
    }

    fn ends(v: &Value) -> (f64, f64) {
        let k = v["knots"].as_array().unwrap();
        (k[0]["x"].as_f64().unwrap(), k[k.len() - 1]["x"].as_f64().unwrap())
    }

    #[test]
    fn few_knots_follow_the_drawn_line() {
        let points = drawn();
        let value = line(&points, "a");
        let knots = value["knots"].as_array().unwrap().len();
        assert!(knots < 45, "{knots} knots");
        let line = VectorLine::parse(&value).unwrap();
        for p in &points {
            let near = line
                .samples
                .windows(2)
                .min_by(|a, b| {
                    let d = |w: &[Sample]| {
                        seg_distance((p.x, p.y), (w[0].point.x, w[0].point.y), (w[1].point.x, w[1].point.y))
                    };
                    d(a).total_cmp(&d(b))
                })
                .unwrap();
            let d = seg_distance(
                (p.x, p.y),
                (near[0].point.x, near[0].point.y),
                (near[1].point.x, near[1].point.y),
            );
            assert!(d < 0.5, "off by {d}");
            assert!((near[0].point.width - p.width).abs() < 0.8, "{} {}", near[0].point.width, p.width);
        }
    }

    #[test]
    fn edited_thickness_reaches_the_brush_apart_from_the_drawn_one() {
        let mut value = line(&drawn(), "a");
        for k in value["knots"].as_array_mut().unwrap() {
            k["width"] = json!(k["width"].as_f64().unwrap() * 2.0);
            k["thick"] = json!(2.0);
            k["alpha"] = json!(0.5);
        }
        let (config, points) = VectorLine::parse(&value).unwrap().stroke().unwrap();
        assert!((points[0].width - 2.0).abs() < 0.01);
        assert_eq!(config.line_profile.unwrap().at(50.0), (2.0, 0.5));
    }

    #[test]
    fn eraser_modes() {
        let strokes = vec![
            straight("h", (0.0, 50.0), (200.0, 50.0)),
            straight("v1", (60.0, 0.0), (60.0, 100.0)),
            straight("v2", (140.0, 0.0), (140.0, 100.0)),
        ];
        let path = [(100.0, 50.0, 5.0)];
        let erase = |mode| erase_lines(&strokes, &path, mode, ids()).unwrap();

        assert_eq!(erase(VectorEraserMode::Touch).len(), 2);

        let cut = erase(VectorEraserMode::Intersection);
        assert_eq!(cut.len(), 4);
        assert!((ends(&cut[0]).1 - 60.0).abs() < 0.1 && (ends(&cut[1]).0 - 140.0).abs() < 0.1);
        assert_eq!(cut[0]["brushId"], strokes[0]["brushId"]);
        assert!((cut[1]["arcStart"].as_f64().unwrap() - 140.0).abs() < 0.1);
        assert_eq!(cut[1]["arcTotal"], json!(200.0));

        let cut = erase(VectorEraserMode::Portion);
        assert!((ends(&cut[0]).1 - 95.0).abs() < 1.0 && (ends(&cut[1]).0 - 105.0).abs() < 1.0);

        assert!(erase_lines(&strokes, &[(100.0, 80.0, 5.0)], VectorEraserMode::Touch, ids()).is_none());
    }

    #[test]
    fn eraser_cuts_a_line_in_several_places() {
        let strokes = vec![straight("h", (0.0, 50.0), (300.0, 50.0))];
        let path = [(100.0, 0.0, 4.0), (100.0, 100.0, 4.0), (200.0, 100.0, 4.0), (200.0, 0.0, 4.0)];
        let cut = erase_lines(&strokes, &path, VectorEraserMode::Portion, ids()).unwrap();
        assert_eq!(cut.len(), 3);
    }

    #[test]
    fn cut_closed_line_stays_one_piece() {
        let mut square = straight("s", (0.0, 0.0), (100.0, 0.0));
        let corner = |x: f64, y: f64| json!({ "x": x, "y": y, "pressure": 1, "width": 4, "corner": true });
        square["knots"] = json!([corner(0.0, 0.0), corner(100.0, 0.0), corner(100.0, 100.0), corner(0.0, 100.0)]);
        square["closed"] = json!(true);
        let cut = erase_lines(&[square], &[(100.0, 50.0, 5.0)], VectorEraserMode::Portion, ids()).unwrap();
        assert_eq!(cut.len(), 1);
        let k = cut[0]["knots"].as_array().unwrap();
        assert!((k[0]["y"].as_f64().unwrap() - 55.0).abs() < 1.0);
        assert!((k[k.len() - 1]["y"].as_f64().unwrap() - 45.0).abs() < 1.0);
    }
}
