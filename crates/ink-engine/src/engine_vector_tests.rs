//! Vector layers inside the real engine thread: a line looks like the same stroke on a raster layer,
//! and edits, previews, the eraser and undo leave the right pixels.

use crate::brush::{BrushTextureKind, NativeBrushConfig};
use crate::document::{CanvasColorMode, CanvasDimensions, LayerNodeMeta, LayerType};
use crate::engine::{EngineConfig, EngineHandle, VectorEdit, VectorEditMode, VectorEditResult};
use crate::history::{StrokeListChange, StrokeListDelta};
use crate::ring::InputProducers;
use crate::tiles::RectI32;
use crate::tools::vector_lines::VectorEraserMode;
use crate::types::{
    CameraState, EngineCommand, EngineEvent, GpuInitPreferences, NativeInputSample, SurfaceTarget, ViewportRect,
};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const W: u32 = 768;
const H: u32 = 512;
const DOC: &str = "vector-doc";
const LAYER: &str = "lines";

struct Rig {
    handle: EngineHandle,
    pens: InputProducers,
    time: f64,
}

impl Rig {
    fn new(vector: bool, cpu: bool) -> Option<Self> {
        let (handle, pens) = EngineHandle::spawn(
            SurfaceTarget::Headless { width: W, height: H },
            EngineConfig {
                doc_width: W,
                doc_height: H,
                gpu_preferences: GpuInitPreferences { force_cpu_renderer: cpu, ..Default::default() },
                ..Default::default()
            },
        )
        .map_err(|e| eprintln!("Skipping: {e}"))
        .ok()?;
        {
            let docs = handle.documents();
            let mut mgr = docs.write();
            let dims = CanvasDimensions { width: W, height: H, dpi: 72 };
            mgr.create_document(DOC, "Vector", dims, CanvasColorMode::Color, "#ffffff", 60.0);
            let doc = mgr.get_document_mut(DOC).unwrap();
            let mut meta = LayerNodeMeta::new_raster(LAYER, "Lines");
            if vector {
                meta.layer_type = LayerType::Vector;
                meta.vector_strokes = Some(json!([]));
            }
            doc.add_layer(meta, None, true, false);
            doc.active_layer_id = Some(LAYER.into());
        }
        handle.send_command(EngineCommand::SyncActiveDocument);
        handle.send_command(EngineCommand::SetVisible(true));
        handle.send_command(EngineCommand::SetViewport(ViewportRect {
            x_px: 0,
            y_px: 0,
            width_px: W,
            height_px: H,
            dpr: 1.0,
        }));
        handle.send_command(EngineCommand::SetCamera(CameraState {
            pan_x: W as f32 * 0.5,
            pan_y: H as f32 * 0.5,
            zoom: 1.0,
            rotation: 0.0,
            flip_x: false,
            flip_y: false,
        }));
        std::thread::sleep(Duration::from_millis(60));
        // Equal times give equal seeds in every engine.
        Some(Self { handle, pens, time: 1000.0 })
    }

    fn brush(&self, brush: &NativeBrushConfig) {
        self.handle.send_command(EngineCommand::SetFullBrushConfig(Box::new(brush.clone())));
        std::thread::sleep(Duration::from_millis(40));
    }

    /// Draws a wave around `y`.
    fn draw(&mut self, y: f32, bend: f32) -> Option<VectorEditResult> {
        self.push(y, bend);
        // The first stroke of a brush waits for its shaders.
        let deadline = Instant::now() + Duration::from_secs(120);
        while Instant::now() < deadline {
            for event in self.handle.events().try_iter() {
                match event {
                    EngineEvent::StrokeCommitted { .. } => return None,
                    EngineEvent::VectorLinesChanged { result, .. } => return Some(result),
                    _ => {}
                }
            }
            std::thread::sleep(Duration::from_millis(4));
        }
        panic!("the stroke was never finished");
    }

    fn push(&mut self, y: f32, bend: f32) {
        let n = 60;
        for i in 0..=n {
            let t = i as f32 / n as f32;
            let phase = if i == 0 { 1 } else if i == n { 3 } else { 2 };
            let sample = NativeInputSample {
                phys_x: 90.0 + t * 580.0,
                phys_y: y + (t * 7.0).sin() * bend,
                pressure: if phase == 3 { 0.0 } else { 0.35 + 0.6 * (t * 3.0).sin().abs() },
                tilt_x: 0.0,
                tilt_y: 0.0,
                twist: 0.0,
                timestamp_ms: self.time,
                buttons: u16::from(phase != 3),
                phase,
                backend: 1,
            };
            self.time += 5.0;
            assert!(self.pens.wintab.push(sample));
        }
        self.time += 500.0;
    }

    fn pixels(&self) -> Vec<u8> {
        let docs = self.handle.documents();
        let mgr = docs.read();
        let layer = mgr.get_document(DOC).unwrap().layer(LAYER).unwrap();
        layer.grid.read_rgba8_rect(RectI32::new(0, 0, W, H), false, Some(mgr.scratch_backend().as_ref())).unwrap()
    }

    fn lines(&self) -> Vec<Value> {
        let docs = self.handle.documents();
        let mgr = docs.read();
        let meta = &mgr.get_document(DOC).unwrap().layer(LAYER).unwrap().meta;
        meta.vector_strokes.as_ref().unwrap().as_array().unwrap().clone()
    }

    fn edit(&self, mode: VectorEditMode, change: Option<StrokeListChange>) -> VectorEditResult {
        let edit = VectorEdit { doc_id: DOC.into(), layer_id: LAYER.into(), mode, change, strokes: None, label: None };
        self.handle.vector_edit(edit).unwrap()
    }

    fn to(&self, after: &[Value]) -> Option<StrokeListChange> {
        StrokeListDelta::between(LAYER, &self.lines(), after).map(|d| d.change().clone())
    }

    fn undo(&self) {
        let docs = self.handle.documents();
        docs.write().get_document_mut(DOC).unwrap().undo();
    }
}

/// Mean difference of the painted pixels, 0 to 255.
fn difference(a: &[u8], b: &[u8]) -> f64 {
    let mut sum = 0.0;
    let mut count = 0.0;
    for (p, q) in a.chunks_exact(4).zip(b.chunks_exact(4)) {
        if p[3] == 0 && q[3] == 0 {
            continue;
        }
        count += 1.0;
        let over_white = |c: &[u8], i: usize| {
            let alpha = f64::from(c[3]) / 255.0;
            f64::from(c[i]) * alpha + 255.0 * (1.0 - alpha)
        };
        sum += (0..3).map(|i| (over_white(p, i) - over_white(q, i)).abs()).sum::<f64>() / 3.0;
    }
    assert!(count > 500.0, "nothing was painted");
    sum / count
}

fn plain() -> NativeBrushConfig {
    NativeBrushConfig {
        fg_color: [0.1, 0.1, 0.6],
        size: 18.0,
        hardness: 0.9,
        spacing: 0.1,
        stabilization: 0.0,
        smoothing: false,
        post_correction: 0,
        ..Default::default()
    }
}

fn tip_png() -> Vec<u8> {
    let mut px = vec![0u8; 64 * 64 * 4];
    for (i, p) in px.chunks_exact_mut(4).enumerate() {
        let (x, y) = (i % 64, i / 64);
        if (x * 7 + y * 13) % 5 < 3 && x > 8 && y > 20 && y < 44 {
            p.copy_from_slice(&[255, 255, 255, 255]);
        }
    }
    crate::io::encode_rgba8_to_png(64, 64, &px).unwrap()
}

fn brushes() -> Vec<(&'static str, NativeBrushConfig, f64)> {
    let mut jitter = plain();
    jitter.dynamics.scatter = 0.4;
    jitter.dynamics.size_jitter = 0.4;
    let mut tip = plain();
    tip.tip_key = Some("tip:vector-test".into());
    tip.spacing = 0.3;
    vec![
        ("round", plain(), 3.0),
        ("paper grain", NativeBrushConfig { grain: 0.7, ..plain() }, 3.5),
        ("picture tip", tip, 6.0),
        ("jitter", jitter, 14.0),
        ("ribbon", NativeBrushConfig { is_ribbon: true, ..plain() }, 3.0),
        (
            "color mixing",
            NativeBrushConfig { color_mixing: true, amount_of_paint: 0.8, density_of_paint: 0.8, ..plain() },
            8.0,
        ),
        (
            "natural paint",
            NativeBrushConfig {
                size: 40.0,
                render_mode: crate::brush::BrushRenderMode::BristleRibbon,
                color_mixing: true,
                bristle: Some(Default::default()),
                natural_paint: Some(crate::brush::NaturalPaintSettings { enabled: true, ..Default::default() }),
                impasto: Some(crate::brush::ImpastoSettings { enabled: true, ..Default::default() }),
                ..plain()
            },
            12.0,
        ),
    ]
}

fn upload_tip(rig: &Rig) {
    let png = tip_png();
    crate::io::vector_brushes::remember_texture("tip:vector-test", BrushTextureKind::Tip, png.clone());
    rig.handle.send_command(EngineCommand::UploadBrushTexture {
        hash: "tip:vector-test".into(),
        kind: BrushTextureKind::Tip,
        is_png: true,
        width: 0,
        height: 0,
        data: png,
    });
}

/// The GPU tests take turns with those of the other modules. `None`: the test has to be left out,
/// because brush strokes crash WARP, the only adapter of the Windows CI. The app never draws on it.
fn gpu_turn(cpu: bool) -> Option<Option<std::sync::MutexGuard<'static, ()>>> {
    if cpu {
        return Some(None);
    }
    let guard = crate::lock_dx12_test();
    let rig = Rig::new(false, false)?;
    if rig.handle.diagnostics().adapter_name.contains("Basic Render") {
        eprintln!("Skipping: brush strokes crash WARP");
        return None;
    }
    Some(Some(guard))
}

fn looks_like_raster(cpu: bool) {
    let Some(_gpu) = gpu_turn(cpu) else { return };
    let mut wrong = Vec::new();
    for (name, brush, allowed) in brushes() {
        let (Some(mut raster), Some(mut vector)) = (Rig::new(false, cpu), Rig::new(true, cpu)) else { return };
        for rig in [&mut raster, &mut vector] {
            upload_tip(rig);
            rig.brush(&brush);
            for y in [160.0, 220.0] {
                rig.draw(y, 60.0);
            }
        }
        assert_eq!(vector.lines().len(), 2, "{name}");
        let off = difference(&raster.pixels(), &vector.pixels());
        // Painted from the lines alone it has to be the same again.
        let first = vector.pixels();
        vector.edit(VectorEditMode::Redraw, None);
        let again = difference(&first, &vector.pixels());
        eprintln!("{name}: {off:.2} from raster, {again:.2} after a redraw");
        if off > allowed || again > 0.6 {
            wrong.push(name);
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

#[test]
fn lines_look_like_raster_strokes() {
    looks_like_raster(false);
}

#[test]
fn lines_look_like_raster_strokes_on_the_cpu() {
    looks_like_raster(true);
}

fn edits(cpu: bool) {
    let Some(_gpu) = gpu_turn(cpu) else { return };
    let Some(mut rig) = Rig::new(true, cpu) else { return };
    rig.brush(&NativeBrushConfig { grain: 0.5, ..plain() });
    for y in [150.0, 200.0, 250.0] {
        let result = rig.draw(y, 70.0).expect("a line");
        assert!(result.change.is_some() && result.entry_id.is_some());
    }
    let drawn = rig.pixels();
    let lines = rig.lines();

    let mut thick = lines.clone();
    for k in thick[1]["knots"].as_array_mut().unwrap() {
        k["width"] = json!(k["width"].as_f64().unwrap() * 2.5);
        k["thick"] = json!(2.5);
        k["alpha"] = json!(0.5);
    }
    let mut thicker = thick.clone();
    thicker[1]["color"] = json!("#ff0000");

    // Previews leave nothing behind.
    rig.edit(VectorEditMode::Preview, rig.to(&thick));
    assert!(difference(&drawn, &rig.pixels()) > 5.0);
    rig.edit(VectorEditMode::Preview, rig.to(&thicker));
    rig.edit(VectorEditMode::Cancel, None);
    assert_eq!(rig.pixels(), drawn);

    rig.edit(VectorEditMode::Preview, rig.to(&thicker));
    rig.edit(VectorEditMode::Commit, rig.to(&thick));
    assert_eq!(rig.lines(), thick);
    let changed = rig.pixels();
    rig.edit(VectorEditMode::Redraw, None);
    assert!(difference(&changed, &rig.pixels()) < 0.01, "an edit paints like a full redraw");
    rig.undo();
    assert_eq!(rig.lines(), lines);
    assert_eq!(rig.pixels(), drawn);

    // Without lines the layer is empty.
    rig.edit(VectorEditMode::Commit, rig.to(&[]));
    assert!(rig.pixels().iter().all(|v| *v == 0));
    rig.undo();
    assert_eq!(rig.pixels(), drawn);

    // The eraser takes the touched line only.
    rig.handle.send_command(EngineCommand::SetVectorEraserMode(VectorEraserMode::Touch));
    rig.brush(&NativeBrushConfig { is_eraser: true, size: 4.0, ..plain() });
    rig.push(480.0, 0.0);
    std::thread::sleep(Duration::from_millis(400));
    assert!(!rig.handle.is_stroke_active());
    assert_eq!(rig.pixels(), drawn, "an eraser that meets no line changes nothing");
}

#[test]
fn edits_and_undo() {
    edits(false);
}

#[test]
fn edits_and_undo_on_the_cpu() {
    edits(true);
}

#[test]
fn eraser_removes_touched_lines() {
    let Some(mut rig) = Rig::new(true, true) else { return };
    rig.brush(&plain());
    rig.draw(100.0, 10.0);
    let first = rig.pixels();
    rig.draw(300.0, 10.0);
    rig.handle.send_command(EngineCommand::SetVectorEraserMode(VectorEraserMode::Touch));
    rig.brush(&NativeBrushConfig { is_eraser: true, ..plain() });
    let result = rig.draw(300.0, 10.0).expect("erased");
    assert!(result.entry_id.is_some());
    assert_eq!(rig.lines().len(), 1);
    assert_eq!(rig.pixels(), first);
    rig.undo();
    assert_eq!(rig.lines().len(), 2);
}

/// Moves the lines with the transform tool; `selected` limits it to a part of the canvas.
fn transformed(cpu: bool) {
    let Some(_gpu) = gpu_turn(cpu) else { return };
    use crate::tools::{TransformMode, TransformUpdatePayload};
    let Some(mut rig) = Rig::new(true, cpu) else { return };
    rig.brush(&NativeBrushConfig { grain: 0.5, ..plain() });
    rig.draw(150.0, 40.0);
    rig.draw(350.0, 40.0);
    let (lines, drawn) = (rig.lines(), rig.pixels());
    let transform = |dx: f64, scale: f64, turn: f64| {
        let shot = rig.handle.transform_begin(TransformMode::Affine, None).unwrap();
        let mut affine = shot.affine;
        affine.x += dx;
        affine.width *= scale;
        affine.height *= scale;
        affine.rotation = turn;
        let payload = TransformUpdatePayload {
            mode: TransformMode::Affine,
            affine: Some(affine),
            corners: None,
            mesh: None,
            puppet_pins: None,
            cage: None,
        };
        rig.handle.transform_update(payload).unwrap();
        assert!(rig.handle.transform_commit().unwrap().modified);
        let events: Vec<_> = rig.handle.events().try_iter().collect();
        assert!(events.iter().any(|e| matches!(e, EngineEvent::VectorLinesChanged { .. })));
    };

    transform(12.0, 1.0, 0.0);
    let moved = rig.lines();
    let x = |line: &Value| line["knots"][0]["x"].as_f64().unwrap();
    assert!((x(&moved[0]) - x(&lines[0]) - 12.0).abs() < 0.01);
    assert_eq!(moved[0]["baseWidth"], lines[0]["baseWidth"]);
    rig.undo();
    assert_eq!((rig.lines(), rig.pixels() == drawn), (lines.clone(), true));

    transform(0.0, 0.5, 0.3);
    let small = rig.pixels();
    let width = |line: &Value| line["baseWidth"].as_f64().unwrap();
    assert!((width(&rig.lines()[0]) - width(&lines[0]) * 0.5).abs() < 0.01);
    rig.edit(VectorEditMode::Redraw, None);
    assert!(difference(&small, &rig.pixels()) < 0.01, "the pixels are those of the moved lines");
    rig.undo();
    assert_eq!((rig.lines(), rig.pixels() == drawn), (lines, true));
}

#[test]
fn a_transform_moves_the_lines() {
    transformed(false);
}

#[test]
fn a_transform_moves_the_lines_on_the_cpu() {
    transformed(true);
}
