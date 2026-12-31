//! Vector layers: every line is painted with the brush it was drawn with.
//!
//! All changes to the lines of a layer go through [`EngineThreadState::vector_edit`]: a stroke of the
//! pen, the eraser, the line tools and lines from other people. Only the tiles that a change can
//! reach are painted again, from all lines that touch them.

use super::*;
use crate::cpu::stroke::{CpuStroke, CpuStrokeTarget};
use crate::document::{Document, ImpastoLayerLight, LayerType};
use crate::history::{StrokeListChange, StrokeListDelta};
use crate::tiles::{allocate_tile_version, CowTileDelta};
use crate::tools::vector::{draw_plain_lines, rasterize_bezier_path, BezierAnchor, BezierPathParams};
use crate::tools::vector_lines::{erase_lines, line_from_stroke, moved_line, needed_textures, VectorLine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::OnceLock;

/// The user's own brush must not get dirty from repainting lines.
const PRESET_KEY: &str = "__vector_lines__";
const TEMP_DOC: &str = "__vector_lines_doc__";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VectorEditMode {
    /// Shows the change on the canvas until the next edit or `Cancel`.
    Preview,
    /// Makes the change one step of the history.
    Commit,
    /// Makes the change without a step: lines of other people.
    Silent,
    /// Puts back what a preview changed.
    Cancel,
    /// Paints every line again.
    Redraw,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorEdit {
    pub doc_id: String,
    pub layer_id: String,
    pub mode: VectorEditMode,
    /// Against the lines of the document, not against an earlier preview.
    #[serde(default)]
    pub change: Option<StrokeListChange>,
    /// The whole list instead of a change, for `Silent` and `Redraw`.
    #[serde(default)]
    pub strokes: Option<Vec<Value>>,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorEditResult {
    pub change: Option<StrokeListChange>,
    pub entry_id: Option<String>,
    pub history: crate::history::HistoryStateSnapshot,
}

/// One entry of the stroke list. It is replaced as a whole when the stroke changes.
struct Listed {
    id: String,
    line: Option<VectorLine>,
    tiles: OnceLock<HashSet<TileCoord>>,
}

type Lines = Vec<Arc<Listed>>;
type Tile = Option<Arc<TileData>>;
/// Paint and relief of a tile.
type TilePair = (Tile, Tile);

impl Listed {
    fn new(stroke: &Value) -> Arc<Self> {
        Arc::new(Self {
            id: stroke.get("id").and_then(Value::as_str).unwrap_or_default().to_string(),
            line: VectorLine::parse(stroke),
            tiles: OnceLock::new(),
        })
    }

    fn tiles(&self, w: u32, h: u32) -> &HashSet<TileCoord> {
        self.tiles.get_or_init(|| self.line.as_ref().map(|l| l.tiles(w, h)).unwrap_or_default())
    }
}

/// A preview on the canvas.
pub(super) struct VectorSession {
    doc_id: String,
    layer_id: String,
    /// Lines of the document.
    base: Lines,
    /// Lines on the canvas.
    shown: Lines,
    /// Tiles as they were without the preview.
    before: HashMap<TileCoord, TilePair>,
    /// Tiles with only the first `below.0` lines, which the preview does not change.
    below: (usize, HashMap<TileCoord, TilePair>),
}

/// Lines of a layer that is being transformed, as they will be after it.
pub(super) struct MovedLines {
    doc_id: String,
    layer_id: String,
    delta: StrokeListDelta,
    strokes: Vec<Value>,
}

/// An empty copy of the layer to paint on.
struct Canvas {
    doc: Document,
    layer_id: String,
    mono: bool,
    scratch: Arc<dyn ScratchBackend>,
}

impl Canvas {
    fn of(doc: &Document, layer_id: &str, scratch: Arc<dyn ScratchBackend>) -> Option<Self> {
        let source = doc.layer(layer_id)?;
        let mut copy = Document::new_blank(TEMP_DOC, "", doc.dimensions, doc.color_mode, "transparent", 60.0, 1);
        copy.layers.clear();
        let mut meta = source.meta.clone();
        meta.parent_id = None;
        meta.locked = false;
        meta.alpha_locked = None;
        meta.vector_strokes = None;
        meta.visible = true;
        copy.add_layer(meta, None, true, false);
        let layer = copy.layer_mut(layer_id)?;
        layer.grid = SparseLayerGrid::new(source.grid.format);
        copy.active_layer_id = Some(layer_id.to_string());
        let mono = source.grid.format == TileFormat::Monochrome1Bit
            || matches!(source.meta.expression_color, Some(ExpressionColor::Monochrome));
        Some(Self { doc: copy, layer_id: layer_id.to_string(), mono, scratch })
    }

    fn size(&self) -> (u32, u32) {
        (self.doc.dimensions.width, self.doc.dimensions.height)
    }

    fn grid(&self) -> &SparseLayerGrid {
        &self.doc.layer(&self.layer_id).expect("the copy keeps its layer").grid
    }

    fn grid_mut(&mut self) -> &mut SparseLayerGrid {
        &mut self.doc.layer_mut(&self.layer_id).expect("the copy keeps its layer").grid
    }

    fn put(&mut self, c: TileCoord, tile: &TilePair) {
        let grid = self.grid_mut();
        if let Some(t) = &tile.0 {
            grid.tiles.insert(c, Arc::clone(t));
        }
        if let Some(t) = &tile.1 {
            grid.impasto_tiles.insert(c, Arc::clone(t));
        }
    }

    fn take(&self, c: TileCoord) -> TilePair {
        tile_pair(self.grid(), c)
    }

    fn write(&mut self, tiles: Vec<(TileCoord, Vec<u8>, u64)>) {
        let id = self.layer_id.clone();
        let layer = self.doc.layer_mut(&id).expect("the copy keeps its layer");
        let mono_thresh = layer.meta.mono_threshold.unwrap_or(128);
        let _ = layer.grid.apply_gpu_committed_tiles(&id, tiles, &HashMap::new(), mono_thresh);
    }
}

fn tile_pair(grid: &SparseLayerGrid, c: TileCoord) -> TilePair {
    (grid.tiles.get(&c).cloned(), grid.impasto_tiles.get(&c).cloned())
}

fn same_pixels(a: &Tile, b: &Tile, scratch: &dyn ScratchBackend) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => {
            Arc::ptr_eq(a, b)
                || matches!(
                    (a.materialize_raw(Some(scratch)), b.materialize_raw(Some(scratch))),
                    (Ok(a), Ok(b)) if a == b
                )
        }
        _ => false,
    }
}

/// Tiles to paint again so that `dirty` comes out right. A brush that picks up paint needs the whole
/// line to be painted on what lies below it.
fn grow_dirty(dirty: &mut HashSet<TileCoord>, lines: &[Arc<Listed>], w: u32, h: u32) {
    let mut wet: Vec<&Arc<Listed>> =
        lines.iter().filter(|l| l.line.as_ref().is_some_and(VectorLine::reads_canvas)).collect();
    loop {
        let before = wet.len();
        wet.retain(|l| {
            let tiles = l.tiles(w, h);
            let touches = !tiles.is_disjoint(dirty);
            if touches {
                dirty.extend(tiles);
            }
            !touches
        });
        if wet.len() == before {
            return;
        }
    }
}

impl EngineThreadState {
    /// The stroke list of a vector layer. Layers without one only hold pixels (balloons of imported
    /// files) and are painted like raster layers.
    fn vector_strokes_of<'a>(doc: &'a Document, layer_id: &str) -> Option<&'a Vec<Value>> {
        let meta = &doc.layer(layer_id)?.meta;
        (meta.layer_type == LayerType::Vector).then_some(meta.vector_strokes.as_ref()?.as_array()?)
    }

    /// Makes the pictures of the brushes available to the renderer.
    fn prepare_line_brushes<'a>(&mut self, lines: impl Iterator<Item = &'a VectorLine>) {
        for (id, kind) in needed_textures(lines) {
            let known = match self.cpu.as_ref() {
                Some(cpu) => cpu.tips.contains(&id, kind),
                None => self.renderer.has_brush_texture(&id, kind),
            };
            if known {
                continue;
            }
            let Some((w, h, px)) = crate::io::vector_brushes::texture(&id) else {
                continue;
            };
            let done = match self.cpu.as_mut() {
                Some(cpu) => cpu.tips.upload(id, kind, false, w, h, px),
                None => self.renderer.upload_brush_texture(id, kind, false, w, h, px),
            };
            if let Err(e) = done {
                eprintln!("[ink-engine] picture of a vector line's brush: {e}");
            }
        }
    }

    /// Paints one line over what is on `canvas` and returns the tiles it wrote.
    fn paint_line(&mut self, canvas: &mut Canvas, line: &VectorLine) -> Result<Vec<TileCoord>, String> {
        let (w, h) = canvas.size();
        let doc_rect = RectI32::new(0, 0, w, h);
        if let Some(fill) = line.fill() {
            let params = BezierPathParams {
                anchors: line.outline().into_iter().map(|[x, y]| BezierAnchor { x, y, handle_in: None, handle_out: None }).collect(),
                closed: true,
                stroke_color: fill.to_string(),
                fill_color: Some(fill.to_string()),
                stroke_width: 0.0,
                opacity: line.opacity(),
                stroke: false,
                fill: true,
                anti_alias: true,
                layer_id: Some(canvas.layer_id.clone()),
            };
            let scratch = Arc::clone(&canvas.scratch);
            rasterize_bezier_path(&mut canvas.doc, &params, Some(scratch.as_ref()))?;
        }
        let Some((mut brush, pts)) = line.stroke() else {
            let scratch = Arc::clone(&canvas.scratch);
            let id = canvas.layer_id.clone();
            let layer = canvas.doc.layer_mut(&id).ok_or("no layer")?;
            let mono_thresh = layer.meta.mono_threshold.unwrap_or(128);
            draw_plain_lines(&mut layer.grid, doc_rect, &[line.plain()], mono_thresh, Some(scratch.as_ref()))?;
            return Ok(Vec::new());
        };
        let Some(&first) = pts.first() else {
            return Ok(Vec::new());
        };
        brush.preset_key = Some(PRESET_KEY.to_string());
        let seed = line.seed;
        let scratch = Arc::clone(&canvas.scratch);
        let read = |c: TileCoord| {
            canvas.grid().tiles.get(&c).and_then(|t| t.to_rgba8(Some(scratch.as_ref()), false).ok())
        };
        let ported = crate::krita::paint_points(&brush, &pts, seed, w, h, read)
            .or_else(|| crate::procreate::paint_points(&brush, &pts, seed, w, h, read))
            .or_else(|| crate::mypaint::paint_points(&brush, &pts, seed, w, h, read));
        if let Some(tiles) = ported {
            let touched = tiles.iter().map(|t| t.0).collect();
            canvas.write(tiles.into_iter().map(|(c, px)| (c, px, allocate_tile_version())).collect());
            return Ok(touched);
        }

        let segs = polyline_to_bezier_segments(&pts, 0.0);
        let total: f64 = pts.windows(2).map(|p| (p[1].x - p[0].x).hypot(p[1].y - p[0].y)).sum();
        let exit_vel = pts.last().map_or(0.0, |p| p.velocity);
        let zoom = line.zoom();
        let dabs_of = |cfg: &NativeBrushConfig, seed: u64, tip: (usize, f32)| {
            let mut emitter = StrokeDabEmitter::new(cfg.clone(), seed, tip.0, tip.1);
            emitter.set_viewport_zoom(zoom);
            let mut dabs = Vec::with_capacity(256);
            emitter.emit_initial_point(&first, Some(total), exit_vel, &mut dabs);
            for seg in &segs {
                emitter.emit_segment(seg, Some(total), exit_vel, &mut dabs);
            }
            emitter.flush_pending_initial_point(Some(total), exit_vel, &mut dabs);
            (dabs, emitter)
        };

        if self.is_cpu_mode() {
            crate::cpu::preview::simplify_brush_for_cpu(&mut brush);
            let tips = &mut self.cpu.as_mut().ok_or("no renderer")?.tips;
            let metrics = tips.metrics(&brush);
            let (dabs, _) = dabs_of(&brush, seed, metrics);
            let set = tips.resolve(&brush);
            let mut stroke =
                CpuStroke::new(&brush, set, CpuStrokeTarget::Raster, canvas.mono, false, None, 0, w, h);
            for c in stroke.stamp(&dabs) {
                stroke.set_base_tile(c, canvas.grid().tiles.get(&c), Some(scratch.as_ref()));
            }
            let tiles = stroke.commit_all_tiles();
            let touched = tiles.iter().map(|t| t.0).collect();
            canvas.write(tiles.into_iter().map(|(c, px)| (c, px, allocate_tile_version())).collect());
            return Ok(touched);
        }

        const SECONDARY: u64 = 0xA5A5_5A5A_F0F0_0F0F;
        let layer_id = canvas.layer_id.clone();
        let renderer = &mut *self.renderer;
        renderer.clean_dirty_brush(Some(PRESET_KEY));
        let grain = StrokeDabEmitter::new(brush.clone(), seed, 1, 1.0).stroke_grain_offset;
        let mut sampled = vec![first];
        if brush.is_natural_paint_brush() || brush.is_color_mixing_stamp_brush() {
            let layer = canvas.doc.layer(&layer_id).cloned().ok_or("no layer")?;
            renderer.begin_natural_paint_stroke(TEMP_DOC, &layer_id, w, h, brush.clone());
            renderer.set_natural_paint_stroke_rand_offset(grain);
            let metrics = renderer.resolve_brush_tip_metrics(&brush);
            if brush.is_natural_paint_brush() {
                Self::sample_segments_for_natural_paint(&segs, &brush, &mut sampled);
                let mut sim = BristleRibbonSimulator::new(&brush, seed as u32);
                sim.set_tip_metrics(&brush, seed, metrics);
                sim.set_viewport_zoom(zoom);
                sim.set_finalize_taper(Some(total), exit_vel);
                let mut capsules = Vec::with_capacity(sampled.len() * 8);
                sim.step_points(&sampled, &brush, &mut capsules);
                sim.flush_pending_tap(&brush, &mut capsules);
                let (velocity, taper) = sim.take_batch_context();
                renderer.brush_engine_mut().natural_paint.set_pending_bristle_context(velocity, taper);
                renderer.dispatch_natural_paint_capsules(&canvas.doc, &layer, &capsules, Some(scratch.as_ref()));
            } else {
                let (dabs, mut emitter) = dabs_of(&brush, seed, metrics);
                let second = brush.build_secondary_brush_config().map(|cfg| {
                    let metrics = renderer.resolve_brush_tip_metrics(&cfg);
                    dabs_of(&cfg, seed ^ SECONDARY, metrics).0
                });
                renderer.brush_engine_mut().natural_paint.set_pending_cmix_telemetry(emitter.take_telemetry());
                renderer.dispatch_color_mixing_dabs_with_secondary(
                    &canvas.doc,
                    &layer,
                    &dabs,
                    &second.unwrap_or_default(),
                    Some(scratch.as_ref()),
                );
            }
            let batch = renderer.commit_natural_paint_to_layer();
            renderer.clear_live_stroke();
            let batch = batch?;
            let touched = batch.color_tiles.iter().map(|t| t.0).collect();
            canvas.write(batch.color_tiles);
            if !batch.impasto_tiles.is_empty() {
                let layer = canvas.doc.layer_mut(&layer_id).ok_or("no layer")?;
                let _ = layer.grid.apply_gpu_committed_impasto_tiles(&layer_id, batch.impasto_tiles, &HashMap::new());
                layer.meta.impasto_light = brush.impasto_layer_light().or(layer.meta.impasto_light.take());
            }
            return Ok(touched);
        }

        renderer.begin_gpu_stroke(w, h, canvas.mono, brush.clone(), grain);
        if brush.is_ribbon_brush() {
            Self::sample_segments_to_points(&segs, brush.size, &mut sampled);
            let mut verts_of = |cfg: &NativeBrushConfig, seed: u64| {
                let (tw, th, sub) = renderer.resolve_ribbon_tip_dims(cfg);
                let mut builder = RibbonMeshBuilder::new(tw, th, sub, seed);
                builder.set_viewport_zoom(zoom);
                let mut verts = Vec::with_capacity(sampled.len() * 6);
                let _ = builder.push_points_with_taper(&sampled, cfg, Some(total), exit_vel, &mut verts);
                let _ = builder.finish(cfg, &mut verts);
                verts
            };
            let verts = verts_of(&brush, seed);
            let second = brush
                .build_secondary_brush_config()
                .filter(|cfg| cfg.is_ribbon)
                .map(|cfg| verts_of(&cfg, seed ^ SECONDARY));
            renderer.stamp_gpu_ribbon_vertices(&verts, &second.unwrap_or_default(), true);
        } else {
            let metrics = renderer.resolve_brush_tip_metrics(&brush);
            let (dabs, _) = dabs_of(&brush, seed, metrics);
            let second = brush.build_secondary_brush_config().map(|cfg| {
                let metrics = renderer.resolve_brush_tip_metrics(&cfg);
                dabs_of(&cfg, seed ^ SECONDARY, metrics).0
            });
            renderer.stamp_gpu_stroke_dabs(&dabs, &second.unwrap_or_default());
        }
        let batch = renderer.commit_gpu_stroke_to_layer(
            TEMP_DOC,
            &layer_id,
            canvas.grid(),
            Some(scratch.as_ref()),
            false,
            canvas.mono,
        );
        renderer.clear_live_stroke();
        let batch = batch?;
        let touched = batch.tiles.iter().map(|t| t.0).collect();
        canvas.write(batch.tiles);
        Ok(touched)
    }

    /// Paints `lines` in order. Returns the written tiles of each.
    fn paint_lines(&mut self, canvas: &mut Canvas, lines: &[&Arc<Listed>]) -> Result<Vec<Vec<TileCoord>>, String> {
        self.prepare_line_brushes(lines.iter().filter_map(|l| l.line.as_ref()));
        let mut out = Vec::with_capacity(lines.len());
        let mut failed = None;
        for listed in lines {
            let touched = match &listed.line {
                Some(line) => match self.paint_line(canvas, line) {
                    Ok(t) => t,
                    Err(e) => {
                        failed = Some(e);
                        break;
                    }
                },
                None => Vec::new(),
            };
            out.push(touched);
        }
        if let Some(r) = self.renderer.0.as_mut() {
            r.release_offscreen_document(TEMP_DOC);
            r.clean_dirty_brush(Some(PRESET_KEY));
        }
        failed.map_or(Ok(out), Err)
    }

    /// Changes the lines of a vector layer, see [`VectorEdit`].
    pub(super) fn vector_edit(&mut self, edit: VectorEdit) -> Result<VectorEditResult, String> {
        self.vector_edit_with(edit, None)
    }

    fn vector_edit_with(&mut self, edit: VectorEdit, stroke_id: Option<String>) -> Result<VectorEditResult, String> {
        let VectorEdit { doc_id, layer_id, mode, change, strokes: list, label } = edit;
        let other = self.vector_session.as_ref().is_some_and(|s| s.doc_id != doc_id || s.layer_id != layer_id);
        if other || mode == VectorEditMode::Cancel {
            self.cancel_vector_preview();
        }
        let (canvas, strokes) = {
            let mgr = self.documents.read();
            let doc = mgr.get_document(&doc_id).ok_or("Document not found")?;
            if mode == VectorEditMode::Cancel {
                return Ok(VectorEditResult { change: None, entry_id: None, history: doc.history.snapshot() });
            }
            let strokes = match Self::vector_strokes_of(doc, &layer_id) {
                Some(s) => s.clone(),
                None => {
                    let layer = doc.layer(&layer_id).ok_or("Layer not found")?;
                    if layer.meta.layer_type != LayerType::Vector {
                        return Err("Not a vector layer".into());
                    }
                    Vec::new()
                }
            };
            if matches!(mode, VectorEditMode::Preview | VectorEditMode::Commit)
                && doc.is_layer_effectively_locked(&layer_id)
            {
                return Err("The layer is locked".into());
            }
            let scratch = Arc::clone(mgr.scratch_backend());
            (Canvas::of(doc, &layer_id, scratch).ok_or("Layer not found")?, strokes)
        };
        let delta = match list {
            Some(list) => StrokeListDelta::between(&layer_id, &strokes, &list),
            None => change.and_then(|c| StrokeListDelta::new(&layer_id, c)),
        };

        // Lines added on top of all others only have to be painted over them.
        let on_top = delta.as_ref().is_some_and(|d| {
            d.removed().next().is_none()
                && d.added().zip(strokes.len()..).all(|((index, _), next)| index == next)
        });
        let painted = if on_top && self.vector_session.is_none() && mode != VectorEditMode::Redraw {
            let added: Lines = delta.iter().flat_map(|d| d.added()).map(|(_, s)| Listed::new(s)).collect();
            self.paint_on_top(canvas, &doc_id, &added)
        } else {
            self.paint_changed(canvas, &doc_id, &layer_id, &strokes, delta.as_ref(), mode)
        };
        let (tiles, light) = match painted {
            Ok(done) => done,
            Err(e) => {
                self.cancel_vector_preview();
                return Err(e);
            }
        };
        let result = self.put_vector_tiles(&doc_id, &layer_id, tiles, light, delta, mode, label, stroke_id);
        self.dirty = true;
        result
    }

    /// Takes a preview off the canvas.
    pub(super) fn cancel_vector_preview(&mut self) {
        let Some(session) = self.vector_session.take() else {
            return;
        };
        let mut gone = Vec::new();
        {
            let mut mgr = self.documents.write();
            let Some(layer) = mgr.get_document_mut(&session.doc_id).and_then(|d| d.layer_mut(&session.layer_id)) else {
                return;
            };
            for (c, tile) in session.before {
                set_pair(&mut layer.grid, c, tile, &mut gone);
            }
            layer.grid.bump_version();
        }
        self.refresh_gpu_after_cpu_stroke(&session.doc_id, &session.layer_id, false, &gone);
        self.dirty = true;
    }

    #[allow(clippy::type_complexity)]
    fn paint_on_top(
        &mut self,
        mut canvas: Canvas,
        doc_id: &str,
        added: &Lines,
    ) -> Result<(HashMap<TileCoord, TilePair>, Option<ImpastoLayerLight>), String> {
        {
            let mgr = self.documents.read();
            let layer = mgr.get_document(doc_id).and_then(|d| d.layer(&canvas.layer_id)).ok_or("Layer not found")?;
            canvas.grid_mut().tiles.clone_from(&layer.grid.tiles);
            canvas.grid_mut().impasto_tiles.clone_from(&layer.grid.impasto_tiles);
        }
        let lines: Vec<&Arc<Listed>> = added.iter().collect();
        let (w, h) = canvas.size();
        let mut coords: HashSet<TileCoord> = added.iter().flat_map(|l| l.tiles(w, h)).copied().collect();
        coords.extend(self.paint_lines(&mut canvas, &lines)?.into_iter().flatten());
        let light = canvas.doc.layer(&canvas.layer_id).and_then(|l| l.meta.impasto_light.clone());
        Ok((coords.into_iter().map(|c| (c, canvas.take(c))).collect(), light))
    }

    #[allow(clippy::type_complexity)]
    fn paint_changed(
        &mut self,
        mut canvas: Canvas,
        doc_id: &str,
        layer_id: &str,
        strokes: &[Value],
        delta: Option<&StrokeListDelta>,
        mode: VectorEditMode,
    ) -> Result<(HashMap<TileCoord, TilePair>, Option<ImpastoLayerLight>), String> {
        let (w, h) = canvas.size();
        let session = self.vector_session.take();
        let (base, shown, before, below) = match session {
            Some(s) => (s.base, s.shown, s.before, s.below),
            None => {
                let base: Lines = strokes.iter().map(Listed::new).collect();
                (base.clone(), base, HashMap::new(), (0, HashMap::new()))
            }
        };
        let mut lines = base.clone();
        if let Some(d) = delta {
            d.apply_to(&mut lines, false, |l| l.id.clone(), Listed::new);
        }

        let mut dirty: HashSet<TileCoord> = HashSet::new();
        if mode == VectorEditMode::Redraw {
            let mgr = self.documents.read();
            if let Some(layer) = mgr.get_document(doc_id).and_then(|d| d.layer(layer_id)) {
                dirty.extend(layer.grid.tiles.keys().chain(layer.grid.impasto_tiles.keys()));
            }
            dirty.extend(lines.iter().flat_map(|l| l.tiles(w, h)));
        } else {
            let on = |list: &Lines| list.iter().map(Arc::as_ptr).collect::<HashSet<_>>();
            let (old, new) = (on(&shown), on(&lines));
            for l in shown.iter().filter(|l| !new.contains(&Arc::as_ptr(l))) {
                dirty.extend(l.tiles(w, h));
            }
            for l in lines.iter().filter(|l| !old.contains(&Arc::as_ptr(l))) {
                dirty.extend(l.tiles(w, h));
            }
            // A line that only moved up or down the list.
            let kept_old = shown.iter().filter(|l| new.contains(&Arc::as_ptr(l)));
            let kept_new = lines.iter().filter(|l| old.contains(&Arc::as_ptr(l)));
            for (a, b) in kept_old.zip(kept_new) {
                if !Arc::ptr_eq(a, b) {
                    dirty.extend(a.tiles(w, h));
                    dirty.extend(b.tiles(w, h));
                }
            }
        }
        // What an earlier preview changed has to be right as well, also where it no longer is.
        let same = base.iter().zip(&lines).take_while(|(a, b)| Arc::ptr_eq(a, b)).count();
        let (below_count, mut cached) = if below.0 == same { below } else { (same, HashMap::new()) };

        let out = loop {
            grow_dirty(&mut dirty, &lines, w, h);
            let touching = |l: &&Arc<Listed>, set: &HashSet<TileCoord>| !l.tiles(w, h).is_disjoint(set);
            let mut missing: HashSet<TileCoord> =
                dirty.iter().filter(|c| !cached.contains_key(c)).copied().collect();
            if !missing.is_empty() && below_count > 0 {
                grow_dirty(&mut missing, &lines[..below_count], w, h);
                let first: Vec<_> = lines[..below_count].iter().filter(|l| touching(l, &missing)).collect();
                self.paint_lines(&mut canvas, &first)?;
                for c in missing {
                    cached.insert(c, canvas.take(c));
                }
            }
            canvas.grid_mut().tiles.clear();
            canvas.grid_mut().impasto_tiles.clear();
            for c in &dirty {
                if let Some(tile) = cached.get(c) {
                    canvas.put(*c, tile);
                }
            }
            let rest: Vec<_> = lines[below_count..].iter().filter(|l| touching(l, &dirty)).collect();
            let touched = self.paint_lines(&mut canvas, &rest)?;
            // A changed line can paint farther than expected.
            let known: HashSet<*const Listed> = shown.iter().map(Arc::as_ptr).collect();
            let far: Vec<TileCoord> = rest
                .iter()
                .zip(touched)
                .filter(|(l, _)| !known.contains(&Arc::as_ptr(l)))
                .flat_map(|(_, t)| t)
                .filter(|c| !dirty.contains(c) && canvas.grid().tiles.contains_key(c))
                .collect();
            if far.is_empty() {
                break dirty.iter().map(|c| (*c, canvas.take(*c))).collect();
            }
            dirty.extend(far);
            canvas.grid_mut().tiles.clear();
            canvas.grid_mut().impasto_tiles.clear();
        };
        let light = canvas.doc.layer(layer_id).and_then(|l| l.meta.impasto_light.clone());
        self.vector_session = Some(VectorSession {
            doc_id: doc_id.to_string(),
            layer_id: layer_id.to_string(),
            base,
            shown: lines,
            before,
            below: (below_count, cached),
        });
        Ok((out, light))
    }

    #[allow(clippy::too_many_arguments)]
    fn put_vector_tiles(
        &mut self,
        doc_id: &str,
        layer_id: &str,
        tiles: HashMap<TileCoord, TilePair>,
        light: Option<ImpastoLayerLight>,
        delta: Option<StrokeListDelta>,
        mode: VectorEditMode,
        label: Option<String>,
        stroke_id: Option<String>,
    ) -> Result<VectorEditResult, String> {
        let mut gone = Vec::new();
        let (result, thumb) = {
            let mut mgr = self.documents.write();
            let scratch = Arc::clone(mgr.scratch_backend());
            let doc = mgr.get_document_mut(doc_id).ok_or("Document not found")?;
            let (doc_w, doc_h) = (doc.dimensions.width, doc.dimensions.height);
            let layer = doc.layer_mut(layer_id).ok_or("Layer not found")?;
            let mut changed = Vec::new();
            for (c, tile) in tiles {
                let now = tile_pair(&layer.grid, c);
                if same_pixels(&now.0, &tile.0, scratch.as_ref()) && same_pixels(&now.1, &tile.1, scratch.as_ref()) {
                    continue;
                }
                changed.push((c, now));
                set_pair(&mut layer.grid, c, tile, &mut gone);
            }
            if layer.grid.has_impasto() && light.is_some() {
                layer.meta.impasto_light = light;
            }
            if !changed.is_empty() {
                layer.grid.bump_version();
            }
            if mode == VectorEditMode::Preview {
                if self.vector_session.is_none() {
                    // Lines were only added on top. The next preview starts from the document again.
                    let strokes = layer.meta.vector_strokes.as_ref().and_then(Value::as_array);
                    let base: Lines = strokes.into_iter().flatten().map(Listed::new).collect();
                    let mut shown = base.clone();
                    if let Some(d) = &delta {
                        d.apply_to(&mut shown, false, |l| l.id.clone(), Listed::new);
                    }
                    self.vector_session = Some(VectorSession {
                        doc_id: doc_id.to_string(),
                        layer_id: layer_id.to_string(),
                        base,
                        shown,
                        before: HashMap::new(),
                        below: (0, HashMap::new()),
                    });
                }
                if let Some(session) = self.vector_session.as_mut() {
                    for (c, tile) in changed {
                        session.before.entry(c).or_insert(tile);
                    }
                }
                let history = doc.history.snapshot();
                (VectorEditResult { change: None, entry_id: None, history }, None)
            } else {
                let mut before = self.vector_session.take().map(|s| s.before).unwrap_or_default();
                for (c, tile) in changed {
                    before.entry(c).or_insert(tile);
                }
                let mut deltas = Vec::new();
                for (c, old) in before {
                    let new = tile_pair(&layer.grid, c);
                    let remote_epoch = layer.grid.remote_epochs.get(&c).copied().unwrap_or(0);
                    for (kind, before, after) in
                        [(TileKind::Raster, old.0, new.0), (TileKind::ImpastoHeight, old.1, new.1)]
                    {
                        if !same_pixels(&before, &after, scratch.as_ref()) {
                            deltas.push(CowTileDelta { layer_id: layer_id.to_string(), kind, coord: c, before, after, remote_epoch });
                        }
                    }
                }
                let thumb = ThumbnailJob {
                    doc_id: doc_id.to_string(),
                    layer_id: layer_id.to_string(),
                    doc_w,
                    doc_h,
                    layer_version: layer.grid.layer_version,
                    is_mask: false,
                };
                if let Some(d) = &delta {
                    if layer.meta.vector_strokes.is_none() {
                        layer.meta.vector_strokes = Some(json!([]));
                    }
                    doc.apply_stroke_list_delta(d, false);
                }
                let changed = !deltas.is_empty() || delta.is_some();
                let entry_id = (mode == VectorEditMode::Commit && changed).then(|| {
                    let label = label.as_deref().unwrap_or("Vector Stroke");
                    doc.record_layer_step(layer_id, "vector", label, deltas, delta.clone(), None, stroke_id)
                });
                doc.dirty_for_render = true;
                let history = doc.history.snapshot();
                let change = delta.map(|d| d.change().clone());
                (VectorEditResult { change, entry_id, history }, changed.then_some(thumb))
            }
        };
        self.refresh_gpu_after_cpu_stroke(doc_id, layer_id, false, &gone);
        if let Some(job) = thumb {
            self.trigger_memory_pager();
            if let Some(tx) = &self.thumb_tx {
                let _ = tx.send(job);
            }
        }
        Ok(result)
    }

    /// The lines that the active transform moves. Of a selection only those that are mostly in it.
    pub(super) fn lines_of_transform(&self) -> Vec<MovedLines> {
        let session = self.cpu.as_ref().and_then(|c| c.transform.as_ref()).map(|t| t.point_map());
        let session = session.or_else(|| self.renderer.0.as_ref()?.transform_engine().point_map());
        let Some((map, from_selection)) = session else {
            return Vec::new();
        };
        let mgr = self.documents.read();
        let Some(doc) = mgr.active_document().filter(|d| d.id == map.doc_id()) else {
            return Vec::new();
        };
        let selected = doc.selection.as_ref().filter(|_| from_selection).map(|s| (s.bounds, s.read_rect(s.bounds)));
        let is_selected = |line: &VectorLine| {
            selected.as_ref().is_none_or(|(b, mask)| {
                let is_inside = |x: f64, y: f64| {
                    let (x, y) = (x.floor() as i64 - i64::from(b.x), y.floor() as i64 - i64::from(b.y));
                    (0..i64::from(b.width)).contains(&x)
                        && (0..i64::from(b.height)).contains(&y)
                        && mask[(y * i64::from(b.width) + x) as usize] >= 128
                };
                line.share(is_inside) >= 0.5
            })
        };
        let moved = |layer_id: &String| {
            let before = Self::vector_strokes_of(doc, layer_id)?;
            let strokes: Vec<Value> = before
                .iter()
                .map(|s| {
                    VectorLine::parse(s)
                        .filter(is_selected)
                        .and_then(|_| moved_line(s, &|x, y| map.map(x, y), map.is_affine()))
                        .unwrap_or_else(|| s.clone())
                })
                .collect();
            let delta = StrokeListDelta::between(layer_id, before, &strokes)
                .or_else(|| from_selection.then(|| StrokeListDelta::nothing(layer_id)))?;
            Some(MovedLines { doc_id: doc.id.clone(), layer_id: layer_id.clone(), delta, strokes })
        };
        map.layer_ids().iter().filter_map(moved).collect()
    }

    /// Paints the lines where a transform moved them, sharper than its scaled pixels, and adds them
    /// to its step in the history.
    pub(super) fn move_lines_with_transform(&mut self, moved: Vec<MovedLines>) {
        for MovedLines { doc_id, layer_id, delta, strokes } in moved {
            let canvas = {
                let mgr = self.documents.read();
                let scratch = Arc::clone(mgr.scratch_backend());
                mgr.get_document(&doc_id).and_then(|d| Canvas::of(d, &layer_id, scratch))
            };
            let Some(canvas) = canvas else { continue };
            let painted = self.paint_changed(canvas, &doc_id, &layer_id, &strokes, None, VectorEditMode::Redraw);
            self.vector_session = None;
            let tiles = match painted {
                Ok((tiles, _)) => tiles,
                Err(e) => {
                    eprintln!("[ink-engine] moved lines were not painted: {e}");
                    HashMap::new()
                }
            };
            let mut gone = Vec::new();
            let result = {
                let mut mgr = self.documents.write();
                let scratch = Arc::clone(mgr.scratch_backend());
                let Some(doc) = mgr.get_document_mut(&doc_id) else { continue };
                doc.apply_stroke_list_delta(&delta, false);
                let entries = doc.history.entries_mut().iter_mut().rev();
                let step = entries.take(4).find(|e| e.meta.action_type == "transform").map(|e| e.meta.id.clone());
                let Some(layer) = doc.layer_mut(&layer_id) else { continue };
                let mut now: HashMap<TileCoord, TilePair> = HashMap::new();
                for (c, tile) in tiles {
                    now.insert(c, tile_pair(&layer.grid, c));
                    set_pair(&mut layer.grid, c, tile, &mut gone);
                }
                layer.grid.bump_version();
                let after: HashMap<TileCoord, (TilePair, u64)> = now
                    .keys()
                    .map(|c| (*c, (tile_pair(&layer.grid, *c), layer.grid.remote_epochs.get(c).copied().unwrap_or(0))))
                    .collect();
                if let Some(entry) = doc.history.entries_mut().iter_mut().find(|e| Some(&e.meta.id) == step.as_ref()) {
                    // The step keeps the pixels from before the transform.
                    let (own, others) = std::mem::take(&mut entry.tile_deltas)
                        .into_iter()
                        .partition(|d| d.layer_id == layer_id && now.contains_key(&d.coord));
                    entry.tile_deltas = others;
                    for d in own {
                        let pair = now.get_mut(&d.coord).expect("only painted tiles are in this part");
                        match d.kind {
                            TileKind::Raster => pair.0 = d.before,
                            TileKind::ImpastoHeight => pair.1 = d.before,
                            _ => entry.tile_deltas.push(d),
                        }
                    }
                    for (c, old) in now {
                        let (new, remote_epoch) = after[&c].clone();
                        for (kind, before, after) in
                            [(TileKind::Raster, old.0, new.0), (TileKind::ImpastoHeight, old.1, new.1)]
                        {
                            if !same_pixels(&before, &after, scratch.as_ref()) {
                                let layer_id = layer_id.clone();
                                entry.tile_deltas.push(CowTileDelta { layer_id, kind, coord: c, before, after, remote_epoch });
                            }
                        }
                    }
                    if !delta.is_nothing() {
                        entry.stroke_list_deltas.push(delta.clone());
                    }
                }
                doc.dirty_for_render = true;
                VectorEditResult { change: Some(delta.change().clone()), entry_id: step, history: doc.history.snapshot() }
            };
            self.refresh_gpu_after_cpu_stroke(&doc_id, &layer_id, false, &gone);
            if !delta.is_nothing() {
                let stroke_id = String::new();
                self.send_reliable_event(EngineEvent::VectorLinesChanged { doc_id, layer_id, stroke_id, result });
            }
        }
    }

    /// Pen-up on a vector layer: the stroke becomes a line, or erases lines. `false` when the stroke
    /// goes elsewhere (the mask, the selection, another layer).
    pub(super) fn finish_vector_stroke(&mut self, lift_timestamp_ms: f64) -> bool {
        let Some(active) = self.active_gpu_stroke.as_ref() else {
            return false;
        };
        if active.is_mask_stroke || active.is_selection_stroke {
            return false;
        }
        let strokes = {
            let mgr = self.documents.read();
            let strokes = mgr
                .get_document(&active.doc_id)
                .filter(|d| !d.is_layer_effectively_locked(&active.layer_id))
                .and_then(|d| Self::vector_strokes_of(d, &active.layer_id));
            match strokes {
                Some(s) => s.clone(),
                None => return false,
            }
        };
        let step = self.stroke_pipeline.end(lift_timestamp_ms);
        self.capture_collab_live_points(None, &step.sealed_segments);
        self.flush_collab_live_stroke();
        let points = step.finalized_points.unwrap_or_else(|| self.stroke_pipeline.committed_points().to_vec());
        let Some(active) = self.active_gpu_stroke.take() else {
            return false;
        };
        // Peers keep the live stroke until the line arrives.
        let live = self.collab_live.take();
        self.active_gpu_stroke = Some(active);
        let active = self.active_gpu_stroke.as_ref().expect("just put back");
        let (doc_id, layer_id, seed) = (active.doc_id.clone(), active.layer_id.clone(), active.stroke_seed);
        let mut brush = active.brush.clone();
        let branches = active.symmetry_branches.clone();
        if self.is_cpu_mode() {
            // The CPU paints a plainer brush. The line keeps the real one.
            brush = NativeBrushConfig {
                taper: brush.taper,
                enable_flick_taper: brush.enable_flick_taper,
                post_correction: brush.post_correction,
                is_eraser: brush.is_eraser,
                ..self.full_brush.clone()
            };
        }
        self.cancel_active_stroke();
        if let Some(&last) = points.last() {
            self.last_stroke_end_point = Some(last);
        }

        let copies: Vec<Vec<StrokePoint>> = std::iter::once(points.clone())
            .chain(branches.iter().map(|b| {
                let mirrored = points.iter().map(|p| {
                    let (x, y) = b.transform_point(p.x, p.y);
                    let (tx, ty) = b.transform_vec(f64::from(p.tilt_x), f64::from(p.tilt_y));
                    StrokePoint { x, y, tilt_x: tx as f32, tilt_y: ty as f32, ..*p }
                });
                mirrored.collect()
            }))
            .collect();
        let stroke_id = format!("stroke-{seed}");
        let after = if points.is_empty() {
            None
        } else if brush.is_effective_eraser() {
            let mut count = 0;
            let mut new_id = || {
                count += 1;
                format!("vline-{seed:x}-{count}")
            };
            let mut list: Option<Vec<Value>> = None;
            for copy in &copies {
                let path: Vec<(f64, f64, f64)> =
                    copy.iter().map(|p| (p.x, p.y, (f64::from(p.width) * 0.5).max(0.5))).collect();
                let now = list.as_ref().unwrap_or(&strokes);
                if let Some(next) = erase_lines(now, &path, self.vector_eraser_mode, &mut new_id) {
                    list = Some(next);
                }
            }
            list
        } else {
            let mut list = strokes.clone();
            for (i, copy) in copies.iter().enumerate() {
                match line_from_stroke(format!("vline-{seed:x}-{i}"), &layer_id, copy, &brush, seed, self.camera.zoom) {
                    Ok(line) => list.push(line),
                    Err(e) => eprintln!("[ink-engine] vector line: {e}"),
                }
            }
            Some(list)
        };
        let change = after
            .and_then(|after| StrokeListDelta::between(&layer_id, &strokes, &after))
            .map(|d| d.change().clone());
        let done = change.map(|change| {
            let label = if brush.is_effective_eraser() { "Erase" } else { "Vector Stroke" };
            let edit = VectorEdit {
                doc_id: doc_id.clone(),
                layer_id: layer_id.clone(),
                mode: VectorEditMode::Commit,
                change: Some(change),
                strokes: None,
                label: Some(label.to_string()),
            };
            self.vector_edit_with(edit, Some(stroke_id.clone()))
        });
        match done {
            Some(Ok(result)) => {
                self.collab_live = None;
                self.send_reliable_event(EngineEvent::VectorLinesChanged { doc_id, layer_id, stroke_id, result });
            }
            other => {
                if let Some(Err(e)) = other {
                    eprintln!("[ink-engine] vector line was not added: {e}");
                }
                self.collab_live = live;
                self.cancel_collab_live_stroke();
            }
        }
        true
    }
}

fn set_pair(grid: &mut SparseLayerGrid, c: TileCoord, tile: TilePair, gone: &mut Vec<TileCoord>) {
    match tile.0 {
        Some(t) => {
            grid.tiles.insert(c, t);
        }
        None => {
            if grid.tiles.remove(&c).is_some() {
                gone.push(c);
            }
        }
    }
    match tile.1 {
        Some(t) => {
            grid.impasto_tiles.insert(c, t);
        }
        None => {
            grid.impasto_tiles.remove(&c);
        }
    }
    grid.mark_lod_ancestors_dirty(c);
}
