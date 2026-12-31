//! A whole MyPaint stroke, with the same outside as `cpu::stroke::CpuStroke`.

use super::brush::{Brush, Event};
use super::spec::{Mapping, S};
use super::surface::{decode, Surface, TPX, TS};
use crate::brush::NativeBrushConfig;
use crate::cpu::stroke::CpuStrokeTarget;
use crate::krita::info::PenPoint;
use crate::krita::smudge::LayerReader;
use crate::krita::stroke::decode_tile;
use crate::memory::ScratchBackend;
use crate::selection::SparseSelectionMask;
use crate::stroke::rulers::SymmetryBranch;
use crate::tiles::{TileCoord, TileData};
use rayon::prelude::*;
use std::collections::HashSet;
use std::sync::Arc;

pub struct MyPaintStroke {
    pub target: CpuStrokeTarget,
    map: Vec<Mapping>,
    color: [f32; 3],
    use_pressure: bool,
    branches: Vec<SymmetryBranch>,
    seed: u64,
    brush: Brush,
    surface: Surface,
    touched: HashSet<TileCoord>,
    pending: HashSet<TileCoord>,
    mask_default: u8,
    mono: bool,
    last: Option<PenPoint>,
    pub dab_count: u64,
}

impl MyPaintStroke {
    /// `None` when the brush has no MyPaint settings.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        brush: &NativeBrushConfig,
        target: CpuStrokeTarget,
        mono_layer: bool,
        alpha_locked: bool,
        selection: Option<SparseSelectionMask>,
        mask_default: u8,
        doc_w: u32,
        doc_h: u32,
        branches: &[SymmetryBranch],
        seed: u64,
    ) -> Option<Self> {
        let mut map = brush.mypaint.as_ref()?.mappings();
        let set = |map: &mut Vec<Mapping>, s: S, v: f32| map[s as usize].base = v;
        set(&mut map, S::RADIUS, (brush.size.max(0.4) / 2.0).ln());
        // MyPaint lets this go up to 2, the slider only to 1.
        let strongest = map[S::OPAQUE as usize].base.max(1.0);
        set(&mut map, S::OPAQUE, strongest * brush.opacity.clamp(0.0, 1.0) * brush.flow.clamp(0.0, 1.0));
        set(&mut map, S::HARDNESS, brush.hardness.clamp(0.0, 1.0));
        let fixed = |map: &mut Vec<Mapping>, s: S, v: f32| map[s as usize] = Mapping::fixed(v);
        if target != CpuStrokeTarget::Raster {
            // A mask is always opaque and a selection has no color.
            fixed(&mut map, S::ERASER, 0.0);
            if target == CpuStrokeTarget::Selection {
                fixed(&mut map, S::SMUDGE, 0.0);
            }
        } else if brush.is_effective_eraser() {
            fixed(&mut map, S::ERASER, 1.0);
            fixed(&mut map, S::SMUDGE, 0.0);
            fixed(&mut map, S::COLORIZE, 0.0);
            fixed(&mut map, S::POSTERIZE, 0.0);
            fixed(&mut map, S::LOCK_ALPHA, 0.0);
        }
        if alpha_locked {
            fixed(&mut map, S::LOCK_ALPHA, 1.0);
        }
        let paint = &map[S::PAINT_MODE as usize];
        let linear = target == CpuStrokeTarget::Raster && (paint.base > 0.0 || !paint.is_constant());
        let doc = (doc_w as i32, doc_h as i32);
        let mut surface = Surface::new(doc, linear);
        if let Some(sel) = selection.filter(|s| !s.is_empty()) {
            for ty in 0..=(doc.1 - 1).max(0) / TS {
                for tx in 0..=(doc.0 - 1).max(0) / TS {
                    let c = TileCoord::new(tx, ty);
                    let t = sel.materialize_tile(c);
                    if t.len() == TPX {
                        surface.selection.insert(c, Arc::new(t));
                    }
                }
            }
        }
        Some(Self {
            target,
            brush: Brush::new(map.clone(), brush.fg_color, linear, seed),
            map,
            color: brush.fg_color,
            use_pressure: brush.use_pressure,
            branches: branches.to_vec(),
            seed,
            surface,
            touched: HashSet::new(),
            pending: HashSet::new(),
            mask_default,
            mono: mono_layer && target == CpuStrokeTarget::Raster,
            last: None,
            dab_count: 0,
        })
    }

    pub fn is_airbrush(&self) -> bool {
        self.brush.sprays()
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    pub fn discard_pending(&mut self) {
        self.pending.clear();
    }

    pub fn take_bounds(&mut self) -> Option<(f32, f32, f32, f32)> {
        self.surface.bounds.take()
    }

    pub fn reset_accumulation(&mut self) {
        self.surface.clear();
        self.brush = Brush::new(self.map.clone(), self.color, self.surface.is_linear(), self.seed);
        self.pending.extend(self.touched.iter().copied());
        self.last = None;
    }

    fn event(&self, p: &PenPoint) -> Event {
        Event {
            x: p.x as f32,
            y: p.y as f32,
            // What MyPaint gives a mouse
            pressure: if self.use_pressure { p.pressure as f32 } else { 0.5 },
            tilt: ((p.x_tilt / 60.0) as f32, (p.y_tilt / 60.0) as f32),
            barrel: (p.rotation / 360.0) as f32,
            edited: ((1.0 + p.grow) as f32, (1.0 - p.fade) as f32),
        }
    }

    /// Moves the pen along `points`; returns tiles touched for the first time.
    pub fn stamp(&mut self, points: &[PenPoint], layer: LayerReader) -> Vec<TileCoord> {
        for p in points {
            let e = self.event(p);
            let time = match self.last {
                Some(l) => (p.time - l.time) / 1000.0,
                None => {
                    self.brush.stroke_to(Event { pressure: 0.0, ..e }, 0.01, &mut self.surface, &self.branches, layer);
                    0.0
                }
            };
            self.brush.stroke_to(e, time, &mut self.surface, &self.branches, layer);
            self.last = Some(*p);
        }
        self.collect(layer)
    }

    pub fn finish(&mut self, layer: LayerReader) -> Vec<TileCoord> {
        if self.surface.dab_count == 0 && self.last.is_some() {
            self.brush.dot(&mut self.surface, &self.branches, layer);
        }
        self.collect(layer)
    }

    fn collect(&mut self, layer: LayerReader) -> Vec<TileCoord> {
        self.surface.flush(layer);
        self.dab_count = self.surface.dab_count;
        let reached = std::mem::take(&mut self.surface.reached);
        self.pending.extend(reached.iter().copied());
        reached.into_iter().filter(|c| self.touched.insert(*c)).collect()
    }

    pub fn set_base_tile(&mut self, c: TileCoord, before: Option<&Arc<TileData>>, scratch: Option<&dyn ScratchBackend>) {
        let (target, default) = self.decode();
        self.surface.base.entry(c).or_insert_with(|| decode_tile(target, default, before, scratch).map(Arc::new));
    }

    pub fn take_live_tiles(&mut self) -> Vec<(TileCoord, Vec<u8>)> {
        let coords: Vec<TileCoord> = self.pending.drain().collect();
        self.commit(&coords)
    }

    pub fn commit_all_tiles(&mut self) -> Vec<(TileCoord, Vec<u8>)> {
        self.pending.clear();
        let coords: Vec<TileCoord> = self.touched.iter().copied().collect();
        self.commit(&coords)
    }

    fn commit(&self, coords: &[TileCoord]) -> Vec<(TileCoord, Vec<u8>)> {
        let linear = self.surface.is_linear();
        coords
            .par_iter()
            .map(|&c| {
                let base = self.surface.base.get(&c).and_then(|b| b.as_deref());
                let mut out = base.cloned().unwrap_or_else(|| vec![0; TPX * 4]);
                let Some(tile) = self.surface.tiles.get(&c) else { return (c, out) };
                // Untouched pixels stay exactly as they were.
                let before = decode(base.map(Vec::as_slice), linear);
                for ((px, new), old) in out.chunks_exact_mut(4).zip(tile).zip(&before) {
                    if new == old {
                        continue;
                    }
                    let a = f32::from(new[3]);
                    for i in 0..3 {
                        let v = if a > 0.0 { (f32::from(new[i]) / a).min(1.0) } else { 0.0 };
                        px[i] = (if linear { v.powf(1.0 / 2.2) } else { v } * 255.0 + 0.5) as u8;
                    }
                    px[3] = (a / 32768.0 * 255.0 + 0.5) as u8;
                    if self.mono {
                        px[3] = if px[3] >= 128 { 255 } else { 0 };
                    }
                    if self.target == CpuStrokeTarget::Mask {
                        let l = 0.299 * f32::from(px[0]) + 0.587 * f32::from(px[1]) + 0.114 * f32::from(px[2]);
                        px[..3].fill(l.round() as u8);
                    }
                }
                (c, out)
            })
            .collect()
    }

    pub fn selection_alpha_tiles(&self) -> Vec<(TileCoord, Vec<u8>)> {
        let byte = |p: &[u16; 4]| (f32::from(p[3]) / 32768.0 * 255.0 + 0.5) as u8;
        let tile = |c: &TileCoord| self.surface.tiles.get(c).map_or_else(|| vec![0; TPX], |t| t.iter().map(byte).collect());
        self.touched.iter().map(|c| (*c, tile(c))).collect()
    }

    /// Decodes a tile for `stamp`'s layer reader.
    pub fn decode(&self) -> (CpuStrokeTarget, u8) {
        (self.target, self.mask_default)
    }
}
