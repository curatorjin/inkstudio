//! Developer tool: paints raw pen lines with imported Krita brushes on a small canvas, for
//! comparing with pictures made by Krita itself.
//!
//!     cargo run -p ink-engine --example krita_bench -- <JOB.json>

use ink_engine::brush::NativeBrushConfig;
use ink_engine::cpu::stroke::CpuStrokeTarget;
use ink_engine::io::decode_png_rgba8;
use ink_engine::krita::info::PenPoint;
use ink_engine::krita::{resources, KritaStroke};
use ink_engine::tiles::TileCoord;
use rayon::prelude::*;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::time::Instant;

#[derive(Deserialize)]
struct Texture {
    hash: String,
    file: PathBuf,
}
#[derive(Deserialize)]
struct Line {
    /// x, y, pressure of both ends.
    a: [f64; 3],
    b: [f64; 3],
}
#[derive(Deserialize)]
struct Picture {
    out: PathBuf,
    config: NativeBrushConfig,
    /// Every line is a stroke of its own.
    lines: Vec<Line>,
    /// Raw RGBA the layer holds before the strokes.
    #[serde(default)]
    base: Option<PathBuf>,
    /// The same for an opaque layer under it.
    #[serde(default)]
    below: Option<PathBuf>,
    #[serde(default)]
    seed: u64,
    /// The same picture painted by Krita (raw RGBA).
    #[serde(default)]
    reference: Option<PathBuf>,
}
#[derive(Deserialize)]
struct Job {
    width: u32,
    height: u32,
    textures: Vec<Texture>,
    pictures: Vec<Picture>,
}

const TILE: usize = 256;

/// Similarity in percent: 100 minus the mean difference over the painted pixels. A pixel counts as
/// painted when either picture changed it; its difference is the largest one among alpha and
/// premultiplied red, green and blue.
fn similarity(a: &[u8], b: &[u8], base: &[u8]) -> (f64, usize, u32) {
    let (mut sum, mut n, mut worst) = (0.0f64, 0usize, 0.0f64);
    for ((p, q), o) in a.chunks_exact(4).zip(b.chunks_exact(4)).zip(base.chunks_exact(4)) {
        let same = |v: &[u8]| v == o || (v[3] == 0 && o[3] == 0);
        if same(p) && same(q) {
            continue;
        }
        let (pa, qa) = (f64::from(p[3]), f64::from(q[3]));
        let mut d = (pa - qa).abs();
        for k in 0..3 {
            d = d.max((f64::from(p[k]) * pa - f64::from(q[k]) * qa).abs() / 255.0);
        }
        sum += d / 255.0;
        n += 1;
        worst = worst.max(d);
    }
    (if n == 0 { 100.0 } else { 100.0 - 100.0 * sum / n as f64 }, n, worst.round() as u32)
}

/// Totals that must agree where chance decides the single pixels: how much paint, how many
/// painted pixels, and the mean color of the paint.
fn totals(px: &[u8], base: &[u8]) -> [f64; 5] {
    let mut t = [0.0; 5];
    for (p, o) in px.chunks_exact(4).zip(base.chunks_exact(4)) {
        if p == o || (p[3] == 0 && o[3] == 0) {
            continue;
        }
        t[1] += 1.0;
        t[0] += (f64::from(p[3]) - f64::from(o[3])).abs()
            + (0..3).map(|k| (f64::from(p[k]) - f64::from(o[k])).abs() * f64::from(o[3]) / 255.0).sum::<f64>();
        for k in 0..3 {
            t[2 + k] += f64::from(p[k]) * f64::from(p[3]) / 255.0;
        }
    }
    for k in 2..5 {
        t[k] /= t[1].max(1.0);
    }
    t
}

/// One tile of a raw picture.
fn cut(px: &[u8], w: usize, h: usize, c: TileCoord) -> Vec<u8> {
    let mut t = vec![0u8; TILE * TILE * 4];
    for y in 0..TILE.min(h.saturating_sub(c.ty as usize * TILE)) {
        let n = TILE.min(w - c.tx as usize * TILE) * 4;
        let from = ((c.ty as usize * TILE + y) * w + c.tx as usize * TILE) * 4;
        t[y * TILE * 4..][..n].copy_from_slice(&px[from..from + n]);
    }
    t
}

fn paint(job: &Job, dir: &Path, pic: &Picture) -> Result<String, String> {
    let (w, h) = (job.width as usize, job.height as usize);
    let mut layer = match &pic.base {
        Some(p) => std::fs::read(dir.join(p)).map_err(|e| e.to_string())?,
        None => vec![0u8; w * h * 4],
    };
    let base = layer.clone();
    let below = pic.below.as_ref().map(|p| std::fs::read(dir.join(p)).map_err(|e| e.to_string())).transpose()?;
    let mut dabs = 0;
    let started = Instant::now();
    for (i, line) in pic.lines.iter().enumerate() {
        let mut stroke = KritaStroke::new(
            &pic.config,
            CpuStrokeTarget::Raster,
            false,
            false,
            None,
            255,
            job.width,
            job.height,
            &[],
            pic.seed + i as u64,
        )
        .ok_or_else(|| format!("{}: no Krita settings or a missing picture", pic.out.display()))?;
        if stroke.wants_picture() {
            let mut all = layer.clone();
            if let Some(b) = &below {
                for (p, q) in all.chunks_exact_mut(4).zip(b.chunks_exact(4)) {
                    let a = u32::from(p[3]);
                    for k in 0..3 {
                        p[k] = ((u32::from(p[k]) * a + u32::from(q[k]) * (255 - a) + 127) / 255) as u8;
                    }
                    p[3] = 255;
                }
            }
            let tiles = (0..h.div_ceil(TILE) as i32).flat_map(|ty| (0..w.div_ceil(TILE) as i32).map(move |tx| TileCoord::new(tx, ty)));
            stroke.set_picture(std::sync::Arc::new(tiles.map(|c| (c, cut(&all, w, h, c))).collect()));
        }
        // Scripted strokes in Krita come from the corner of the document.
        stroke.set_start((0.0, 0.0));
        let read = |c: TileCoord| {
            Some(cut(&layer, w, h, c))
        };
        let pen = |p: [f64; 3]| PenPoint { x: p[0], y: p[1], pressure: p[2], ..PenPoint::default() };
        for c in stroke.stamp(&[pen(line.a), pen(line.b)], &read) {
            stroke.set_base_rgba(c, read(c));
        }
        let tiles = stroke.commit_all_tiles();
        dabs += stroke.dab_count;
        for (c, t) in tiles {
            for y in 0..TILE.min(h.saturating_sub(c.ty as usize * TILE)) {
                let n = TILE.min(w - c.tx as usize * TILE) * 4;
                let to = ((c.ty as usize * TILE + y) * w + c.tx as usize * TILE) * 4;
                layer[to..to + n].copy_from_slice(&t[y * TILE * 4..][..n]);
            }
        }
    }
    let ms = started.elapsed().as_secs_f64() * 1e3;
    std::fs::write(dir.join(&pic.out), &layer).map_err(|e| e.to_string())?;
    let name = pic.out.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let Some(reference) = &pic.reference else { return Ok(format!("{name} {dabs} dabs {ms:.1} ms")) };
    let reference = std::fs::read(dir.join(reference)).map_err(|e| format!("{name}: {e}"))?;
    let (s, n, worst) = similarity(&layer, &reference, &base);
    let (a, b) = (totals(&layer, &base), totals(&reference, &base));
    Ok(serde_json::json!({
        "id": name, "similarity": s, "pixels": n, "worst": worst, "dabs": dabs, "ms": ms,
        "ours": a, "krita": b,
    })
    .to_string())
}

fn main() -> Result<(), String> {
    let path = PathBuf::from(std::env::args_os().nth(1).ok_or("Usage: krita_bench <JOB.json>")?);
    let dir = path.parent().unwrap_or(Path::new(".")).to_path_buf();
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let job: Job = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    for t in &job.textures {
        let png = std::fs::read(dir.join(&t.file)).map_err(|e| e.to_string())?;
        let (w, h, rgba) = decode_png_rgba8(&png)?;
        resources::insert(&t.hash, w as usize, h as usize, &rgba);
    }
    let done: Vec<Result<String, String>> =
        job.pictures.par_iter().map(|p| paint(&job, &dir, p)).collect();
    let mut lines = String::new();
    for r in done {
        match r {
            Ok(line) => lines += &(line + "\n"),
            Err(e) => eprintln!("FAILED {e}"),
        }
    }
    std::fs::write(dir.join("results.jsonl"), lines).map_err(|e| e.to_string())
}
