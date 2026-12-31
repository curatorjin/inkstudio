//! Developer tool: paints pen lines with imported Procreate brushes, for comparing with the
//! previews inside Procreate's own files.
//!
//!     cargo run --release -p ink-engine --example procreate_bench -- <BRUSHES.json>
//!
//! Every line on stdin is a JSON list of jobs, done jobs answer with `done`. A job writes the
//! alpha of its picture as raw bytes.

use ink_engine::brush::NativeBrushConfig;
use ink_engine::cpu::stroke::CpuStrokeTarget;
use ink_engine::io::decode_png_rgba8;
use ink_engine::krita::info::PenPoint;
use ink_engine::krita::resources;
use ink_engine::procreate::ProcreateStroke;
use ink_engine::tiles::TILE_SIZE;
use rayon::prelude::*;
use serde::Deserialize;
use std::collections::HashMap;
use std::io::BufRead;
use std::path::PathBuf;

#[derive(Deserialize)]
struct Brushes {
    /// Texture key and its PNG.
    textures: HashMap<String, PathBuf>,
    brushes: Vec<NativeBrushConfig>,
}

#[derive(Deserialize)]
struct Job {
    brush: usize,
    size: f32,
    /// Pixels of the picture against pixels of the pen line.
    scale: f32,
    w: u32,
    h: u32,
    /// x, y, pressure.
    pen: Vec<[f64; 3]>,
    seed: u64,
    out: PathBuf,
}

fn paint(b: &NativeBrushConfig, j: &Job) -> Vec<u8> {
    let mut b = b.clone();
    let k = f64::from(j.scale);
    b.size = j.size * j.scale;
    if let Some(spec) = b.procreate.as_deref_mut() {
        for s in [spec.grain.as_mut(), spec.dual.as_mut().and_then(|d| d.brush.grain.as_mut())].into_iter().flatten() {
            s.scale *= j.scale;
        }
    }
    let pen: Vec<PenPoint> = j
        .pen
        .iter()
        .enumerate()
        .map(|(i, p)| PenPoint {
            x: p[0] * k,
            y: p[1] * k,
            pressure: p[2],
            x_tilt: 0.0,
            y_tilt: 0.0,
            rotation: 0.0,
            tangential: 0.0,
            time: i as f64 * 4.0,
            speed: 0.0,
            grow: 0.0,
            fade: 0.0,
        })
        .collect();
    let mut s = ProcreateStroke::new(&b, CpuStrokeTarget::Raster, false, false, None, 255, j.w, j.h, &[], j.seed)
        .expect("a picture is missing");
    s.set_length(&pen);
    s.stamp(&pen, &|_| None);
    s.finish(&|_| None);
    let (w, h, ts) = (j.w as usize, j.h as usize, TILE_SIZE as usize);
    let mut out = vec![0u8; w * h];
    for (c, px) in s.commit_all_tiles() {
        let (ox, oy) = (c.tx as usize * ts, c.ty as usize * ts);
        for y in oy..(oy + ts).min(h) {
            for x in ox..(ox + ts).min(w) {
                out[y * w + x] = px[((y - oy) * ts + x - ox) * 4 + 3];
            }
        }
    }
    out
}

fn main() {
    let list = std::env::args().nth(1).expect("path of the brush list");
    let list: Brushes = serde_json::from_slice(&std::fs::read(list).expect("brush list")).expect("brush list");
    for (key, file) in &list.textures {
        let png = decode_png_rgba8(&std::fs::read(file).expect("texture")).expect("png");
        resources::insert(key, png.0 as usize, png.1 as usize, &png.2);
    }
    for line in std::io::stdin().lock().lines() {
        let jobs: Vec<Job> = serde_json::from_str(&line.expect("stdin")).expect("jobs");
        jobs.par_iter().for_each(|j| std::fs::write(&j.out, paint(&list.brushes[j.brush], j)).expect("picture"));
        println!("done");
    }
}
