//! Strokes of imported Krita, Procreate and MyPaint brushes. They are painted on the CPU (see
//! [`crate::krita`], [`crate::procreate`] and [`crate::mypaint`]) with
//! either renderer: the changed tiles go into the layer while the pen moves, and pen-up commits
//! them like any CPU stroke.

use super::*;
use crate::cpu::stroke::{CpuStroke, CpuStrokeTarget};
use crate::krita::info::PenPoint;
use crate::krita::smudge::Picture;
use crate::krita::stroke::{decode_tile, flatten, pen_point};
use crate::krita::KritaStroke;
use crate::mypaint::MyPaintStroke;
use crate::procreate::ProcreateStroke;

/// Pen points waiting for the next frame.
pub(super) struct KritaPen {
    start_ms: f64,
    pending: Vec<PenPoint>,
    last: Option<PenPoint>,
}

impl KritaPen {
    pub(super) fn new(start_ms: f64) -> Self {
        Self { start_ms, pending: Vec::with_capacity(64), last: None }
    }

    pub(super) fn push(&mut self, first: Option<StrokePoint>, segments: &[CubicBezierSegment]) {
        self.pending.extend(first.map(|p| pen_point(&p, self.start_ms)));
        for s in segments {
            flatten(s, self.start_ms, &mut self.pending);
        }
        self.last = self.pending.last().copied().or(self.last);
    }
}

/// What the live update and the commit need from a stroke painted on the CPU.
pub(super) trait LiveStroke {
    fn target(&self) -> CpuStrokeTarget;
    fn has_pending(&self) -> bool;
    fn discard_pending(&mut self);
    fn take_live_tiles(&mut self) -> Vec<(TileCoord, Vec<u8>)>;
    fn commit_all_tiles(&mut self) -> Vec<(TileCoord, Vec<u8>)>;
    fn selection_alpha_tiles(&self) -> Vec<(TileCoord, Vec<u8>)>;
    fn set_base_tile(&mut self, c: TileCoord, before: Option<&Arc<TileData>>, scratch: Option<&dyn ScratchBackend>);
}

macro_rules! live_stroke {
    ($t:ty) => {
        impl LiveStroke for $t {
            fn target(&self) -> CpuStrokeTarget {
                self.target
            }
            fn has_pending(&self) -> bool {
                <$t>::has_pending(self)
            }
            fn discard_pending(&mut self) {
                <$t>::discard_pending(self)
            }
            fn take_live_tiles(&mut self) -> Vec<(TileCoord, Vec<u8>)> {
                <$t>::take_live_tiles(self)
            }
            fn commit_all_tiles(&mut self) -> Vec<(TileCoord, Vec<u8>)> {
                <$t>::commit_all_tiles(self)
            }
            fn selection_alpha_tiles(&self) -> Vec<(TileCoord, Vec<u8>)> {
                <$t>::selection_alpha_tiles(self)
            }
            fn set_base_tile(&mut self, c: TileCoord, before: Option<&Arc<TileData>>, scratch: Option<&dyn ScratchBackend>) {
                <$t>::set_base_tile(self, c, before, scratch)
            }
        }
    };
}
live_stroke!(CpuStroke);

/// A stroke painted the way another program does it.
pub(super) enum PortStroke {
    Krita(KritaStroke),
    Procreate(ProcreateStroke),
    MyPaint(MyPaintStroke),
}

macro_rules! either {
    ($s:expr, $x:ident => $e:expr) => {
        match $s {
            PortStroke::Krita($x) => $e,
            PortStroke::Procreate($x) => $e,
            PortStroke::MyPaint($x) => $e,
        }
    };
}

impl PortStroke {
    fn is_airbrush(&self) -> bool {
        match self {
            Self::Krita(s) => s.is_airbrush(),
            Self::MyPaint(s) => s.is_airbrush(),
            Self::Procreate(_) => false,
        }
    }
    fn dab_count(&self) -> u64 {
        either!(self, s => s.dab_count)
    }
    fn reset_accumulation(&mut self) {
        either!(self, s => s.reset_accumulation())
    }
}

impl LiveStroke for PortStroke {
    fn target(&self) -> CpuStrokeTarget {
        either!(self, s => s.target)
    }
    fn has_pending(&self) -> bool {
        either!(self, s => s.has_pending())
    }
    fn discard_pending(&mut self) {
        either!(self, s => s.discard_pending())
    }
    fn take_live_tiles(&mut self) -> Vec<(TileCoord, Vec<u8>)> {
        either!(self, s => s.take_live_tiles())
    }
    fn commit_all_tiles(&mut self) -> Vec<(TileCoord, Vec<u8>)> {
        either!(self, s => s.commit_all_tiles())
    }
    fn selection_alpha_tiles(&self) -> Vec<(TileCoord, Vec<u8>)> {
        either!(self, s => s.selection_alpha_tiles())
    }
    fn set_base_tile(&mut self, c: TileCoord, before: Option<&Arc<TileData>>, scratch: Option<&dyn ScratchBackend>) {
        either!(self, s => s.set_base_tile(c, before, scratch))
    }
}

impl EngineThreadState {
    /// The active stroke, when it is painted on the CPU.
    pub(super) fn live_stroke(&mut self) -> Option<&mut dyn LiveStroke> {
        if let Some(s) = self.krita_stroke.as_deref_mut() {
            return Some(s);
        }
        self.cpu.as_mut()?.stroke.as_mut().map(|s| s as &mut dyn LiveStroke)
    }

    pub(super) fn take_live_stroke(&mut self) -> Option<Box<dyn LiveStroke>> {
        if let Some(s) = self.krita_stroke.take() {
            return Some(s);
        }
        self.cpu.as_mut()?.stroke.take().map(|s| Box::new(s) as Box<dyn LiveStroke>)
    }

    /// Starts a stroke with a Krita, Procreate or MyPaint brush. `false` when its images are not here yet.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn krita_begin_stroke(
        &mut self,
        doc_id: &str,
        layer_id: &str,
        doc_w: u32,
        doc_h: u32,
        mono_layer: bool,
        is_mask_stroke: bool,
        brush: &NativeBrushConfig,
        branches: &[SymmetryBranch],
        seed: u64,
    ) -> bool {
        let (alpha_locked, selection, mask_default) = {
            let mut mgr = self.documents.write();
            let Some(doc) = mgr.get_document_mut(doc_id) else { return false };
            let selection = doc.selection.as_ref().map(|s| s.clone_without_floating());
            let Some(layer) = doc.layer_mut(layer_id) else { return false };
            layer.grid.live_clean.clear();
            layer.grid.live_clean_mask.clear();
            let locked = !is_mask_stroke && layer.meta.alpha_locked.unwrap_or(false);
            (locked, selection, layer.grid.mask_default_value)
        };
        let target = if is_mask_stroke { CpuStrokeTarget::Mask } else { CpuStrokeTarget::Raster };
        if brush.procreate.is_some() {
            let stroke = ProcreateStroke::new(
                brush, target, mono_layer, alpha_locked, selection, mask_default, doc_w, doc_h, branches, seed,
            );
            self.krita_stroke = stroke.map(|s| Box::new(PortStroke::Procreate(s)));
            return self.krita_stroke.is_some();
        }
        if brush.mypaint.is_some() {
            let stroke = MyPaintStroke::new(
                brush, target, mono_layer, alpha_locked, selection, mask_default, doc_w, doc_h, branches, seed,
            );
            self.krita_stroke = stroke.map(|s| Box::new(PortStroke::MyPaint(s)));
            return self.krita_stroke.is_some();
        }
        let Some(mut stroke) = KritaStroke::new(
            brush, target, mono_layer, alpha_locked, selection, mask_default, doc_w, doc_h, branches, seed,
        ) else {
            return false;
        };
        if stroke.wants_picture() {
            match self.krita_picture(doc_id) {
                Ok(p) => stroke.set_picture(p),
                Err(e) => eprintln!("[ink-engine] All-layer mixing is off for this stroke: {e}"),
            }
        }
        self.krita_stroke = Some(Box::new(PortStroke::Krita(stroke)));
        true
    }

    /// All visible layers together, cut into tiles.
    fn krita_picture(&mut self, doc_id: &str) -> Result<Picture, String> {
        let (mut snapshot, scratch) = {
            let mgr = self.documents.read();
            let doc = mgr.get_document(doc_id).ok_or("no document")?;
            (doc.clone_cow_snapshot_for_tool(), Arc::clone(mgr.scratch_backend()))
        };
        let scratch = Some(scratch.as_ref());
        snapshot.settle_snapshot_for_saving(scratch)?;
        let options = crate::compositor::FlattenOptions::default();
        let (w, h, px) = if self.is_cpu_mode() {
            super::cpu_mode::cpu_flatten_document(&snapshot, scratch, &options)?
        } else {
            self.renderer.render_document_flattened(&snapshot, scratch, &options)?
        };
        Ok(Arc::new(crate::krita::cut_tiles(&px, w as usize, h as usize)))
    }

    /// Paints the waiting pen points. `finish` = the pen is up.
    pub(super) fn krita_flush(&mut self, active: &mut ActiveGpuStroke, finish: bool) {
        let ActiveStrokeKind::Krita(pen) = &mut active.kind else { return };
        let Some(mut stroke) = self.krita_stroke.take() else { return };
        if stroke.is_airbrush() && !finish && pen.pending.is_empty() {
            // The pen rests: the airbrush goes on spraying.
            let time = clock::now_ms() - pen.start_ms;
            if let Some(p) = pen.last.as_mut().filter(|p| time > p.time + 4.0) {
                p.time = time;
                pen.pending.push(*p);
            }
        }
        let points = std::mem::take(&mut pen.pending);
        if points.is_empty() && !finish {
            self.krita_stroke = Some(stroke);
            return;
        }
        let dabs = stroke.dab_count();
        let newly = self.krita_paint(&mut stroke, active, &points, finish);
        let bounds = either!(&mut *stroke, s => s.take_bounds());
        self.active_stroke_dabs += stroke.dab_count() - dabs;
        self.krita_stroke = Some(stroke);
        self.perf_counters.stamp_dispatches.fetch_add(1, Ordering::Relaxed);
        self.capture_cow_before_tiles(active, &newly);
        self.cpu_set_stroke_bases(active, &newly);
        if let Some(b) = bounds {
            self.expand_frame_dirty_doc_aabb(b);
            self.dirty = true;
        }
    }

    /// Paints the whole stroke again from its corrected points.
    pub(super) fn krita_repaint(&mut self, active: &mut ActiveGpuStroke, points: &[StrokePoint], segments: &[CubicBezierSegment]) {
        if let Some(s) = self.krita_stroke.as_mut() {
            s.reset_accumulation();
        }
        if let ActiveStrokeKind::Krita(pen) = &mut active.kind {
            pen.pending.clear();
            pen.push(points.first().copied(), segments);
            if let Some(PortStroke::Procreate(s)) = self.krita_stroke.as_deref_mut() {
                s.set_length(&pen.pending);
            }
        }
        self.krita_flush(active, true);
    }

    fn krita_paint(&self, stroke: &mut PortStroke, active: &ActiveGpuStroke, points: &[PenPoint], finish: bool) -> Vec<TileCoord> {
        let mgr = self.documents.read();
        let scratch = Arc::clone(mgr.scratch_backend());
        let Some(layer) = mgr.get_document(&active.doc_id).and_then(|d| d.layer(&active.layer_id)) else {
            return Vec::new();
        };
        let (target, mask_default) = either!(&*stroke, s => s.decode());
        let (before, now) = if active.is_mask_stroke {
            (&active.before_mask_tiles, &layer.grid.mask_tiles)
        } else {
            (&active.before_tiles, &layer.grid.tiles)
        };
        // The layer already shows the stroke: what was there before comes from the snapshots.
        let read = |c: TileCoord| {
            let tile = before.get(&c).map_or_else(|| now.get(&c), Option::as_ref);
            decode_tile(target, mask_default, tile, Some(scratch.as_ref()))
        };
        let mut newly = either!(stroke, s => s.stamp(points, &read));
        if finish {
            newly.extend(either!(stroke, s => s.finish(&read)));
        }
        newly
    }

    /// GPU renderer: small copies of the tiles a CPU stroke wrote, for zoomed-out views.
    pub(super) fn refresh_gpu_after_cpu_stroke(&mut self, doc_id: &str, layer_id: &str, is_mask: bool, cleared: &[TileCoord]) {
        if self.is_cpu_mode() || !self.renderer.is_present() {
            return;
        }
        if is_mask {
            self.renderer.invalidate_compositor_cache();
            self.pending_doc_sync = true;
            return;
        }
        let dirty_lods: [Vec<TileCoord>; crate::tiles::LOD_LEVELS] = {
            let mut mgr = self.documents.write();
            let Some(layer) = mgr.get_document_mut(doc_id).and_then(|d| d.layer_mut(layer_id)) else { return };
            layer.grid.dirty_lods.each_mut().map(|set| set.drain().collect())
        };
        let mgr = self.documents.read();
        let scratch = Arc::clone(mgr.scratch_backend());
        let Some(doc) = mgr.get_document(doc_id) else { return };
        let Some(layer) = doc.layer(layer_id) else { return };
        let mono = crate::memory::layer_mono_mipmap_threshold(layer, doc.color_mode);
        let lod = crate::compositor::select_lod_for_zoom(self.camera.zoom * self.viewport.dpr.max(0.5));
        self.renderer.update_layer_mipmaps_for_active_lod(
            doc_id, layer_id, &layer.grid, &dirty_lods, cleared, lod, mono, Some(scratch.as_ref()),
        );
    }
}
