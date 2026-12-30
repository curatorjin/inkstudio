//! QuickShape: holding the pen still at the end of a stroke turns the stroke into a clean shape.
//!
//! The engine watches for the hold and reports the raw path (`QuickShapePhase::Hold`). The host
//! recognizes the shape and answers with `EngineCommand::QuickShapeApply`; the stroke is then
//! painted again along the shape with the same brush. Until the pen lifts, its movement no longer
//! paints: it is reported (`QuickShapePhase::Drag`) and the host answers with the adjusted shape.
//! The lift commits the stroke as usual, so a shape is one history entry.

use super::*;
use crate::types::{QuickShapeEvent, QuickShapePhase};

const HOLD_MS: f64 = 350.0;
/// How far the pen may tremble during the hold (screen px).
const HOLD_TOLERANCE_PX: f64 = 6.0;
/// Shorter strokes never turn into a shape (canvas px).
const MIN_TRAVEL_DOC: f64 = 24.0;
const DRAG_INTERVAL_MS: f64 = 16.0;
/// A stroke this long is a scribble, not a shape.
const MAX_SAMPLES: usize = 20_000;

pub(super) struct QuickShapeStroke {
    id: u32,
    /// Raw input with the position in canvas pixels.
    samples: Vec<(f64, f64, NativeInputSample)>,
    anchor: (f64, f64),
    anchor_ms: f64,
    travel: f64,
    /// The hold at the current anchor was reported.
    reported: bool,
    /// Any event was sent, so the host waits for the end.
    announced: bool,
    applied: bool,
    /// Same seed for every repaint: scattered dabs must not jump while the shape is adjusted.
    seed: Option<u64>,
    drag_pending: bool,
    last_drag_ms: f64,
}

/// The shape `begin_native_gpu_stroke` paints instead of starting at a pen position.
pub(super) struct QuickShapeReplay {
    pub points: Vec<[f64; 2]>,
    pub corners: Vec<bool>,
    pub seed: Option<u64>,
}

impl EngineThreadState {
    /// Starts watching the stroke that was just begun with `sample`.
    pub(super) fn quick_shape_begin(&mut self, x: f64, y: f64, sample: NativeInputSample) {
        self.quick_shape_end();
        let paints = self
            .active_gpu_stroke
            .as_ref()
            .is_some_and(|s| !s.is_selection_stroke && !s.brush.is_eraser);
        let erases = (sample.buttons & 8) != 0
            || self.policy.active_tool == crate::types::NativeToolKind::Eraser;
        if !self.quick_shape_enabled || !paints || erases {
            return;
        }
        self.quick_shape_counter = self.quick_shape_counter.wrapping_add(1);
        self.quick_shape = Some(QuickShapeStroke {
            id: self.quick_shape_counter,
            samples: vec![(x, y, sample)],
            anchor: (x, y),
            anchor_ms: clock::now_ms(),
            travel: 0.0,
            reported: false,
            announced: false,
            applied: false,
            seed: None,
            drag_pending: false,
            last_drag_ms: 0.0,
        });
    }

    /// Records a pen move. Returns true when the stroke is a shape already and must not paint it.
    pub(super) fn quick_shape_move(&mut self, x: f64, y: f64, sample: NativeInputSample) -> bool {
        let tolerance = HOLD_TOLERANCE_PX / self.camera.zoom.max(0.01) as f64;
        let Some(qs) = self.quick_shape.as_mut() else {
            return false;
        };
        let (lx, ly, last) = qs.samples[qs.samples.len() - 1];
        if qs.applied {
            if (lx, ly) != (x, y) || last.buttons != sample.buttons {
                qs.samples[0] = (x, y, sample);
                qs.drag_pending = true;
            }
            return true;
        }
        if qs.samples.len() >= MAX_SAMPLES {
            return false;
        }
        qs.travel += (x - lx).hypot(y - ly);
        qs.samples.push((x, y, sample));
        if (x - qs.anchor.0).hypot(y - qs.anchor.1) > tolerance {
            qs.anchor = (x, y);
            qs.anchor_ms = clock::now_ms();
            qs.reported = false;
        }
        false
    }

    /// Per-loop housekeeping: reports a hold, the latest drag position and the end of the stroke.
    pub(super) fn quick_shape_tick(&mut self, now_ms: f64) {
        if self.quick_shape.is_none() {
            return;
        }
        if self.active_gpu_stroke.is_none() {
            self.quick_shape_end();
            return;
        }
        if self.pending_post_present_commit_ms.is_some() {
            return;
        }
        let ruler = self.stroke_pipeline.is_ruler_active();
        let Some(qs) = self.quick_shape.as_mut() else {
            return;
        };
        let phase = if qs.applied {
            if !qs.drag_pending || now_ms - qs.last_drag_ms < DRAG_INTERVAL_MS {
                return;
            }
            qs.drag_pending = false;
            qs.last_drag_ms = now_ms;
            QuickShapePhase::Drag
        } else {
            if qs.reported
                || ruler
                || qs.travel < MIN_TRAVEL_DOC
                || qs.samples.len() >= MAX_SAMPLES
                || now_ms - qs.anchor_ms < HOLD_MS
            {
                return;
            }
            qs.reported = true;
            QuickShapePhase::Hold
        };
        qs.announced = true;
        let (x, y, sample) = qs.samples[qs.samples.len() - 1];
        let points = if phase == QuickShapePhase::Hold {
            qs.samples.iter().map(|s| [s.0, s.1]).collect()
        } else {
            Vec::new()
        };
        let event = QuickShapeEvent {
            id: qs.id,
            phase,
            points,
            x,
            y,
            shift: (sample.buttons & 0x0100) != 0,
            alt: (sample.buttons & 0x0200) != 0,
        };
        self.send_reliable_event(EngineEvent::QuickShape(event));
    }

    /// The pen lifted or the stroke was cancelled.
    fn quick_shape_end(&mut self) {
        let Some(qs) = self.quick_shape.take() else {
            return;
        };
        if qs.announced {
            let (x, y, _) = qs.samples[qs.samples.len() - 1];
            self.send_reliable_event(EngineEvent::QuickShape(QuickShapeEvent {
                id: qs.id,
                phase: QuickShapePhase::End,
                points: Vec::new(),
                x,
                y,
                shift: false,
                alt: false,
            }));
        }
    }

    /// True while the pen adjusts a shape instead of painting.
    pub(super) fn is_quick_shape_applied(&self) -> bool {
        self.active_gpu_stroke.is_some() && self.quick_shape.as_ref().is_some_and(|q| q.applied)
    }

    /// Paints stroke `id` again along `points` (`[x, y, corner]`). Ignored when the pen has
    /// already lifted: that stroke stays as it was drawn.
    pub(super) fn quick_shape_apply(&mut self, id: u32, points: &[[f64; 3]]) {
        if self.active_gpu_stroke.is_none()
            || self.pending_post_present_commit_ms.is_some()
            || points.len() < 2
            || points.iter().flatten().any(|v| !v.is_finite())
            || self.quick_shape.as_ref().is_none_or(|q| q.id != id)
        {
            return;
        }
        let Some(mut qs) = self.quick_shape.take() else {
            return;
        };
        if !qs.applied {
            // From now on only the last position matters.
            qs.applied = true;
            self.quick_shape_style = typical_sample(&qs.samples);
            qs.samples.drain(..qs.samples.len() - 1);
        }
        let backend = self.active_stroke_backend;
        let mouse_start = self.active_mouse_stroke_start;
        self.cancel_active_stroke();
        self.quick_shape_replay = Some(QuickShapeReplay {
            points: points.iter().map(|p| [p[0], p[1]]).collect(),
            corners: points.iter().map(|p| p[2] > 0.5).collect(),
            seed: qs.seed,
        });
        let style = self.quick_shape_style;
        self.begin_native_gpu_stroke(points[0][0], points[0][1], style, false, false);
        self.quick_shape_replay = None;
        if let Some(active) = self.active_gpu_stroke.as_ref() {
            qs.seed = Some(active.stroke_seed);
            self.active_stroke_backend = backend;
            self.active_mouse_stroke_start = mouse_start;
        }
        self.quick_shape = Some(qs);
    }
}

/// Pressure, tilt and twist for the whole shape: the sample with the typical pressure of the
/// stroke's middle, away from the soft touchdown and the resting end.
fn typical_sample(samples: &[(f64, f64, NativeInputSample)]) -> NativeInputSample {
    let n = samples.len();
    let (from, to) = if n >= 6 {
        (n * 15 / 100, (n * 85).div_ceil(100))
    } else {
        (0, n)
    };
    let mut middle: Vec<NativeInputSample> = samples[from..to].iter().map(|s| s.2).collect();
    middle.sort_by(|a, b| a.pressure.total_cmp(&b.pressure));
    let mut s = middle[(middle.len() * 55 / 100).min(middle.len() - 1)];
    s.pressure = s.pressure.clamp(0.05, 1.0);
    s.buttons = 1;
    s.phase = 1;
    s
}
