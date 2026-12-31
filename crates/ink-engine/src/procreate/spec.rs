//! Settings of an imported Procreate brush, as `src/types/procreateBrush.ts` sends them.
//! Size, opacity, flow, spacing, angle and roundness come from the ordinary brush fields.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcreateShape {
    /// Texture key; empty for the round tips Procreate ships itself.
    pub image: String,
    pub inverted: bool,
    /// Edge of a round tip: 0 hard, 1 soft.
    pub softness: f32,
    /// Pixels are picked without smoothing.
    pub nearest: bool,
    /// How much the tip turns with the stroke, -1 to 1.
    pub rotation: f32,
    /// Random turn of every stamp, 0 to 2.
    pub scatter: f32,
    pub count: u32,
    pub count_jitter: f32,
    pub randomised: bool,
    pub flip_x: bool,
    pub flip_y: bool,
    pub azimuth: bool,
    pub roll: bool,
    pub roundness_jitter: f32,
    pub roundness_jitter_x: f32,
    /// Roundness at no and at full pressure (tilt).
    pub pressure_roundness: [f32; 2],
    pub tilt_roundness: [f32; 2],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcreateGrain {
    pub image: String,
    pub inverted: bool,
    pub nearest: bool,
    /// Lies still on the canvas; otherwise it travels with the tip.
    pub texturized: bool,
    pub movement: f32,
    pub scale: f32,
    pub zoom: f32,
    pub rotation: f32,
    pub depth: f32,
    pub depth_minimum: f32,
    pub depth_jitter: f32,
    pub offset_jitter: bool,
    pub mode: String,
    pub brightness: f32,
    pub contrast: f32,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcreateTaper {
    pub start: f32,
    pub end: f32,
    pub size: f32,
    pub opacity: f32,
    pub tip: f32,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcreateWet {
    pub dilution: f32,
    pub charge: f32,
    pub attack: f32,
    pub pull: f32,
    pub grade: f32,
    pub blur: f32,
    pub blur_jitter: f32,
    pub wetness_jitter: f32,
}

/// Hue, saturation, lightness, darkness and second color.
pub type Shifts = [f32; 5];

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcreateColor {
    pub stamp: Shifts,
    pub stroke: Shifts,
    /// Hue, saturation, brightness, second color.
    pub pressure: [f32; 4],
    pub tilt: [f32; 4],
    pub roll: [f32; 4],
}

/// `amount` of the pen on a value and the curve it goes through.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcreateResponse {
    pub amount: f32,
    pub curve: Vec<[f32; 2]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcreateBrushSpec {
    pub shape: ProcreateShape,
    pub grain: Option<ProcreateGrain>,
    pub taper: ProcreateTaper,
    pub wet: ProcreateWet,
    pub color: ProcreateColor,
    pub spacing_jitter: f32,
    pub jitter_lateral: f32,
    pub jitter_linear: f32,
    pub fall_off: f32,
    /// lightGlaze, uniformGlaze, intenseGlaze, heavyGlaze, uniformBlending or intenseBlending.
    pub rendering: String,
    pub wet_edges: f32,
    pub burnt_edges: f32,
    pub burnt_mode: String,
    pub blend_mode: String,
    /// Below 0 when off.
    pub alpha_threshold: f32,
    pub speed_size: f32,
    pub speed_opacity: f32,
    pub speed_spacing: f32,
    pub jitter_size: f32,
    pub jitter_opacity: f32,
    pub pressure_curve: Vec<[f32; 2]>,
    pub pressure_size: ProcreateResponse,
    pub pressure_opacity: ProcreateResponse,
    pub pressure_flow: ProcreateResponse,
    pub pressure_bleed: ProcreateResponse,
    /// Tilt (0 flat, 1 upright) under which the settings below begin to work.
    pub tilt_angle: f32,
    pub tilt_opacity: f32,
    pub tilt_gradation: f32,
    pub tilt_bleed: f32,
    pub tilt_size: f32,
    pub dual: Option<Box<ProcreateDual>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcreateDual {
    pub mode: String,
    /// Size against the main brush.
    pub size: f32,
    pub spacing: f32,
    pub flow: f32,
    pub opacity: f32,
    pub angle: f32,
    pub roundness: f32,
    pub brush: ProcreateBrushSpec,
}

impl Default for ProcreateShape {
    fn default() -> Self {
        Self {
            image: String::new(),
            inverted: false,
            softness: 0.0,
            nearest: false,
            rotation: 0.0,
            scatter: 0.0,
            count: 1,
            count_jitter: 0.0,
            randomised: false,
            flip_x: false,
            flip_y: false,
            azimuth: false,
            roll: false,
            roundness_jitter: 0.0,
            roundness_jitter_x: 0.0,
            pressure_roundness: [1.0; 2],
            tilt_roundness: [1.0; 2],
        }
    }
}

impl Default for ProcreateGrain {
    fn default() -> Self {
        Self {
            image: String::new(),
            inverted: false,
            nearest: false,
            texturized: false,
            movement: 1.0,
            scale: 1.0,
            zoom: 1.0,
            rotation: 0.0,
            depth: 1.0,
            depth_minimum: 0.0,
            depth_jitter: 0.0,
            offset_jitter: false,
            mode: "multiply".into(),
            brightness: 0.0,
            contrast: 0.0,
        }
    }
}

impl Default for ProcreateBrushSpec {
    fn default() -> Self {
        Self {
            shape: ProcreateShape::default(),
            grain: None,
            taper: ProcreateTaper::default(),
            wet: ProcreateWet::default(),
            color: ProcreateColor::default(),
            spacing_jitter: 0.0,
            jitter_lateral: 0.0,
            jitter_linear: 0.0,
            fall_off: 0.0,
            rendering: "lightGlaze".into(),
            wet_edges: 0.0,
            burnt_edges: 0.0,
            burnt_mode: "multiply".into(),
            blend_mode: "normal".into(),
            alpha_threshold: -1.0,
            speed_size: 0.0,
            speed_opacity: 0.0,
            speed_spacing: 0.0,
            jitter_size: 0.0,
            jitter_opacity: 0.0,
            pressure_curve: Vec::new(),
            pressure_size: ProcreateResponse::default(),
            pressure_opacity: ProcreateResponse::default(),
            pressure_flow: ProcreateResponse::default(),
            pressure_bleed: ProcreateResponse::default(),
            tilt_angle: 0.0,
            tilt_opacity: 0.0,
            tilt_gradation: 0.0,
            tilt_bleed: 0.0,
            tilt_size: 0.0,
            dual: None,
        }
    }
}

impl Default for ProcreateDual {
    fn default() -> Self {
        Self {
            mode: "normal".into(),
            size: 1.0,
            spacing: 0.1,
            flow: 1.0,
            opacity: 1.0,
            angle: 0.0,
            roundness: 1.0,
            brush: ProcreateBrushSpec::default(),
        }
    }
}

impl ProcreateBrushSpec {
    /// The size, opacity and flow switch of the brush is off.
    pub fn ignore_pressure(&mut self) {
        for r in [&mut self.pressure_size, &mut self.pressure_opacity, &mut self.pressure_flow, &mut self.pressure_bleed] {
            r.amount = 0.0;
        }
        self.shape.pressure_roundness = [self.shape.pressure_roundness[1]; 2];
        self.color.pressure = [0.0; 4];
    }

    /// The finished stroke is painted once more: only then is its length known.
    pub fn needs_length(&self) -> bool {
        self.taper.end > 0.0 && (self.taper.size > 0.0 || self.taper.opacity > 0.0)
    }

    /// The stroke can hold more than one color.
    pub fn is_colorful(&self) -> bool {
        let c = &self.color;
        c.stamp.iter().any(|v| *v != 0.0)
            || [c.pressure, c.tilt, c.roll].iter().flatten().any(|v| *v != 0.0)
            || self.is_wet()
    }

    pub fn is_wet(&self) -> bool {
        self.wet.pull > 0.0 && (self.wet.dilution > 0.0 || self.wet.charge < 0.0)
    }
}
