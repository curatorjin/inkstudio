//! Lines and shapes of SAI 2: the file keeps their curves but not how they look.

use super::reader::Reader;
use super::sai2::FULL;
use std::collections::HashMap;

struct Shape {
    id: u32,
    next: u32,
    /// Blue, green, red and opacity, from 0 to 1, multiplied by the opacity
    color: [f32; 4],
    size: f32,
    density: f32,
    /// From 0, the softest edge, to 4
    hardness: u32,
    paths: Vec<Path>,
}

struct Path {
    closed: bool,
    points: Vec<Point>,
}

struct Point {
    id: u32,
    at: [f64; 2],
    before: [f64; 2],
    after: [f64; 2],
    width: f32,
    density: f32,
    /// Pressure between this point and the next one: the part of the way, width and density
    between: Vec<(f64, f32, f32)>,
}

fn read(data: &[u8]) -> Result<Vec<Shape>, String> {
    let mut r = Reader::new(data);
    let mut shapes = Vec::new();
    while r.left() >= 4 && r.array::<4>()? != [0; 4] {
        let len = r.u32_le()? as usize;
        let mut s = Reader::new(r.take(len)?);
        let id = s.u32_le()?;
        if id == 0 {
            continue;
        }
        let mut shape = Shape { id, next: s.u32_le()?, color: [0.0; 4], size: 1.0, density: 1.0, hardness: 4, paths: Vec::new() };
        loop {
            let tag = s.array::<4>()?;
            if tag == [0; 4] {
                break;
            }
            let len = s.u32_le()? as usize;
            let mut d = Reader::new(s.take(len)?);
            match &tag {
                b"scol" | b"fcol" => {
                    for part in &mut shape.color {
                        *part = (f32::from(d.u16_le()?) / FULL as f32).min(1.0);
                    }
                }
                b"inkd" => {
                    shape.size = d.f32_le()?.clamp(0.0, 5000.0);
                    shape.density = d.f32_le()?.clamp(0.0, 1.0);
                    d.take(12)?;
                    shape.hardness = d.u32_le()?.min(4);
                }
                _ => {}
            }
        }
        while s.u32_le()? != 0 {
            shape.paths.push(read_path(&mut s)?);
        }
        shapes.push(shape);
    }
    Ok(in_order(shapes))
}

fn read_path(r: &mut Reader) -> Result<Path, String> {
    r.take(12)?;
    let offset = [r.f64_le()?, r.f64_le()?];
    let closed = r.array::<4>()?[1] != 0;
    let mut points: Vec<Point> = Vec::new();
    loop {
        let id = r.u32_le()?;
        if id == 0 {
            break;
        }
        let mut place = || Ok::<_, String>([r.f64_le()? + offset[0], r.f64_le()? + offset[1]]);
        let (at, before, after) = (place()?, place()?, place()?);
        let (width, density) = (r.f32_le()?, r.f32_le()?);
        r.take(4)?;
        points.push(Point { id, at, before, after, width, density, between: Vec::new() });
    }
    loop {
        let owner = r.u32_le()?;
        if owner == 0 {
            break;
        }
        let mut between = Vec::new();
        while r.u32_le()? != 0 {
            between.push((r.f64_le()?.clamp(0.0, 1.0), r.f32_le()?, r.f32_le()?));
            r.take(4)?;
        }
        between.sort_by(|a, b| a.0.total_cmp(&b.0));
        if let Some(point) = points.iter_mut().find(|p| p.id == owner) {
            point.between = between;
        }
    }
    Ok(Path { closed, points })
}

/// Each object names the one that lies over it.
fn in_order(shapes: Vec<Shape>) -> Vec<Shape> {
    let first = shapes.iter().find(|s| !shapes.iter().any(|o| o.next == s.id)).map_or(0, |s| s.id);
    let order: Vec<u32> = shapes.iter().map(|s| s.id).collect();
    let mut left: HashMap<u32, Shape> = shapes.into_iter().map(|s| (s.id, s)).collect();
    let mut sorted = Vec::new();
    let mut id = first;
    while let Some(shape) = left.remove(&id) {
        id = shape.next;
        sorted.push(shape);
    }
    sorted.extend(order.into_iter().filter_map(|id| left.remove(&id)));
    sorted
}

/// Draws a layer of lines (`lines`) or filled shapes, straight RGBA of the canvas.
pub fn draw(data: &[u8], lines: bool, width: u32, height: u32) -> Result<Vec<u8>, String> {
    let (w, h) = (width as usize, height as usize);
    let mut picture = vec![0f32; w * h * 4];
    for shape in read(data)? {
        let (cover, area) = if lines { stroke(&shape, w, h) } else { fill(&shape, width, height) };
        let [x0, y0, x1, y1] = area;
        for y in y0..y1 {
            for x in x0..x1 {
                let cover = cover[(y - y0) * (x1 - x0) + x - x0];
                if cover > 0.0 {
                    let px = &mut picture[(y * w + x) * 4..][..4];
                    let left = 1.0 - shape.color[3] * cover;
                    for (to, from) in px.iter_mut().zip(shape.color) {
                        *to = from * cover + *to * left;
                    }
                }
            }
        }
    }
    let to_rgba = |px: &[f32]| {
        let part = |i: usize| (px[i] / px[3].max(1e-6) * 255.0).round().clamp(0.0, 255.0) as u8;
        [part(2), part(1), part(0), (px[3] * 255.0).round().clamp(0.0, 255.0) as u8]
    };
    Ok(picture.chunks_exact(4).flat_map(to_rgba).collect())
}

/// How much of each pixel in an area (left, top, right, bottom) is covered.
type Cover = (Vec<f32>, [usize; 4]);

fn fill(shape: &Shape, width: u32, height: u32) -> Cover {
    use resvg::tiny_skia::{FillRule, Mask, PathBuilder, Transform};
    let mut builder = PathBuilder::new();
    for path in shape.paths.iter().filter(|p| p.points.len() > 1) {
        let f = |p: [f64; 2]| (p[0] as f32, p[1] as f32);
        let start = f(path.points[0].at);
        builder.move_to(start.0, start.1);
        for i in 0..path.points.len() {
            let (from, to) = (&path.points[i], &path.points[(i + 1) % path.points.len()]);
            let (a, b, c) = (f(from.after), f(to.before), f(to.at));
            builder.cubic_to(a.0, a.1, b.0, b.1, c.0, c.1);
        }
        builder.close();
    }
    let (Some(path), Some(mut mask)) = (builder.finish(), Mask::new(width, height)) else {
        return (Vec::new(), [0; 4]);
    };
    mask.fill_path(&path, FillRule::Winding, true, Transform::identity());
    (mask.data().iter().map(|v| f32::from(*v) / 255.0).collect(), [0, 0, width as usize, height as usize])
}

fn curve(from: &Point, to: &Point, t: f64) -> [f64; 2] {
    let s = 1.0 - t;
    let part = |i: usize| {
        s * s * s * from.at[i] + 3.0 * s * s * t * from.after[i] + 3.0 * s * t * t * to.before[i] + t * t * t * to.at[i]
    };
    [part(0), part(1)]
}

fn stroke(shape: &Shape, w: usize, h: usize) -> Cover {
    // Places along the lines with the radius and density there
    let mut dots: Vec<([f64; 2], f64, f32)> = Vec::new();
    for path in &shape.paths {
        let count = path.points.len();
        if count == 1 {
            dots.push((path.points[0].at, f64::from(shape.size * path.points[0].width) / 2.0, path.points[0].density));
        }
        let segments = if path.closed { count } else { count.saturating_sub(1) };
        for i in 0..segments {
            let (from, to) = (&path.points[i], &path.points[(i + 1) % count]);
            let rough: f64 = [(from.at, from.after), (from.after, to.before), (to.before, to.at)]
                .iter()
                .map(|(a, b)| (a[0] - b[0]).hypot(a[1] - b[1]))
                .sum();
            let steps = (rough * 2.0).ceil().clamp(1.0, 40_000.0) as usize;
            let places: Vec<[f64; 2]> = (0..=steps).map(|s| curve(from, to, s as f64 / steps as f64)).collect();
            let mut lengths = vec![0.0; steps + 1];
            for s in 1..=steps {
                let (a, b) = (places[s - 1], places[s]);
                lengths[s] = lengths[s - 1] + (a[0] - b[0]).hypot(a[1] - b[1]);
            }
            let total = lengths[steps].max(1e-9);
            let mut stops = vec![(0.0, from.width, from.density)];
            stops.extend(&from.between);
            stops.push((1.0, to.width, to.density));
            for (place, length) in places.iter().zip(lengths) {
                let at = length / total;
                let next = stops.iter().position(|s| s.0 >= at).unwrap_or(stops.len() - 1).max(1);
                let (a, b) = (stops[next - 1], stops[next]);
                let t = ((at - a.0) / (b.0 - a.0).max(1e-9)).clamp(0.0, 1.0) as f32;
                let smooth = t * t * (3.0 - 2.0 * t);
                let mix = |a: f32, b: f32| a + (b - a) * smooth;
                dots.push((*place, f64::from(shape.size * mix(a.1, b.1)) / 2.0, mix(a.2, b.2)));
            }
        }
    }
    dots.retain(|(at, radius, _)| at.iter().all(|v| v.is_finite()) && radius.is_finite());
    let edge = |radius: f64| 1.0 + radius * f64::from(4 - shape.hardness) * 0.2;
    let bound = |axis: usize, side: f64, size: usize| {
        let places = dots.iter().map(|(at, radius, _)| at[axis] + side * (radius + edge(*radius)));
        let end = if side < 0.0 { places.fold(f64::MAX, f64::min) } else { places.fold(f64::MIN, f64::max) };
        (if side < 0.0 { end.floor() } else { end.ceil() }).clamp(0.0, size as f64) as usize
    };
    let area = [bound(0, -1.0, w), bound(1, -1.0, h), bound(0, 1.0, w), bound(1, 1.0, h)];
    let [x0, y0, x1, y1] = area;
    if x0 >= x1 || y0 >= y1 {
        return (Vec::new(), [0; 4]);
    }
    let mut cover = vec![0f32; (x1 - x0) * (y1 - y0)];
    let mut last: Option<[f64; 2]> = None;
    for (at, radius, density) in dots {
        // Thick lines need fewer places.
        let step = (radius * 0.04).max(0.2);
        if last.is_some_and(|l| (l[0] - at[0]).hypot(l[1] - at[1]) < step) {
            continue;
        }
        last = Some(at);
        let edge = edge(radius);
        let reach = radius + edge / 2.0;
        let range = |center: f64, from: usize, to: usize| {
            let place = |v: f64| v.clamp(from as f64, to as f64) as usize;
            place((center - reach - 0.5).floor())..place((center + reach + 0.5).ceil())
        };
        // Lines thinner than a pixel are fainter instead.
        let strength = (density.clamp(0.0, 1.0) * shape.density) * (radius * 2.0).min(1.0) as f32;
        for y in range(at[1], y0, y1) {
            for x in range(at[0], x0, x1) {
                let distance = (x as f64 + 0.5 - at[0]).hypot(y as f64 + 0.5 - at[1]);
                let value = ((reach - distance) / edge).clamp(0.0, 1.0) as f32 * strength;
                let to = &mut cover[(y - y0) * (x1 - x0) + x - x0];
                *to = to.max(value);
            }
        }
    }
    (cover, area)
}
