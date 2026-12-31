//! Krita brush settings as the importer hands them over (`NativeBrushConfig::krita`).
//!
//! Size, opacity, flow, spacing, angle and color come from the ordinary brush fields so the user
//! can edit them; everything Krita-specific lives here.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

fn one() -> f64 {
    1.0
}
fn yes() -> bool {
    true
}

/// One dynamic sensor (`<params id="pressure">`) of a curve option.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KritaSensor {
    pub id: String,
    /// Krita curve string (`"0,0;1,1;"`); empty = straight line.
    #[serde(default)]
    pub curve: String,
    /// Length of fade (dabs), distance (px) and time (ms) sensors.
    #[serde(default)]
    pub length: i32,
    #[serde(default)]
    pub periodic: bool,
    #[serde(default)]
    pub angle_offset: f64,
    #[serde(default)]
    pub locked_angle: bool,
    #[serde(default)]
    pub fan_corners: bool,
    #[serde(default)]
    pub fan_corners_step: f64,
}

/// `KisCurveOption`: a strength plus sensors.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KritaOption {
    #[serde(default)]
    pub checked: bool,
    #[serde(default = "yes")]
    pub use_curve: bool,
    /// How several sensors combine: 0 multiply, 1 add, 2 max, 3 min, 4 difference.
    #[serde(default)]
    pub curve_mode: u8,
    #[serde(default = "one")]
    pub value: f64,
    #[serde(default)]
    pub min: f64,
    #[serde(default = "one")]
    pub max: f64,
    /// Set when all sensors share one curve.
    #[serde(default)]
    pub common_curve: Option<String>,
    #[serde(default)]
    pub sensors: Vec<KritaSensor>,
}

/// One dimension of an image pipe (`.gih`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KritaPipeRank {
    pub rank: i32,
    /// `constant`, `incremental`, `angular`, `velocity`, `random`, `pressure`, `xtilt`, `ytilt`.
    pub mode: String,
}

/// Brush tip: generated (`auto`) or images (one, or several for a pipe).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KritaTip {
    pub auto: bool,
    pub rect: bool,
    /// `default`, `soft` or `gauss`.
    pub generator: String,
    pub ratio: f64,
    pub hfade: f64,
    pub vfade: f64,
    pub spikes: i32,
    pub antialias: bool,
    pub softness_curve: String,
    pub randomness: f64,
    pub density: f64,
    /// Texture keys of the tip images (uploaded as `BrushTextureKind::Krita`).
    pub images: Vec<String>,
    /// 0 alpha mask, 1 image stamp, 2 lightness map, 3 gradient map.
    pub application: u8,
    pub auto_mid_point: bool,
    pub mid_point: f64,
    pub brightness: f64,
    pub contrast: f64,
    pub pipe: Vec<KritaPipeRank>,
    pub spacing: f64,
    pub auto_spacing: bool,
    pub auto_spacing_coeff: f64,
    /// Radians.
    pub angle: f64,
    /// Longest side in document pixels at 100% (masking tip and fallback size).
    pub size: f64,
}

impl Default for KritaTip {
    fn default() -> Self {
        Self {
            auto: true,
            rect: false,
            generator: "default".into(),
            ratio: 1.0,
            hfade: 1.0,
            vfade: 1.0,
            spikes: 2,
            antialias: true,
            softness_curve: String::new(),
            randomness: 0.0,
            density: 1.0,
            images: Vec::new(),
            application: 0,
            auto_mid_point: false,
            mid_point: 127.0,
            brightness: 0.0,
            contrast: 0.0,
            pipe: Vec::new(),
            spacing: 0.1,
            auto_spacing: false,
            auto_spacing_coeff: 1.0,
            angle: 0.0,
            size: 0.0,
        }
    }
}

/// Texture page ("Pattern").
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KritaTexture {
    pub image: String,
    pub scale: f64,
    pub brightness: f64,
    pub contrast: f64,
    pub neutral_point: f64,
    pub offset_x: i32,
    pub offset_y: i32,
    pub random_offset_x: bool,
    pub random_offset_y: bool,
    /// Index into Krita's `TexturingMode`.
    pub mode: u8,
    pub soft: bool,
    pub cutoff_policy: u8,
    pub cutoff_left: i32,
    pub cutoff_right: i32,
    pub invert: bool,
}

impl Default for KritaTexture {
    fn default() -> Self {
        Self {
            image: String::new(),
            scale: 1.0,
            brightness: 0.0,
            contrast: 1.0,
            neutral_point: 0.5,
            offset_x: 0,
            offset_y: 0,
            random_offset_x: false,
            random_offset_y: false,
            mode: 0,
            soft: false,
            cutoff_policy: 0,
            cutoff_left: 0,
            cutoff_right: 255,
            invert: false,
        }
    }
}

/// Color smudge engine settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KritaSmudge {
    /// `false` = smearing, `true` = dulling.
    pub dulling: bool,
    pub smear_alpha: bool,
    pub new_engine: bool,
    /// Picks up the whole picture, not only its own layer.
    pub merged: bool,
    /// 1 overwrite, 2 overlay (lightness-map tips).
    pub thickness_mode: u8,
}

impl Default for KritaSmudge {
    fn default() -> Self {
        Self { dulling: false, smear_alpha: true, new_engine: false, merged: false, thickness_mode: 1 }
    }
}

/// Second brush that masks the first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KritaMasking {
    pub composite_op: String,
    /// Size of the masking tip relative to the main one.
    #[serde(default = "one")]
    pub size_coeff: f64,
    #[serde(default = "one")]
    pub opacity: f64,
    #[serde(default = "one")]
    pub flow: f64,
    pub brush: Box<KritaBrushSpec>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KritaBrushSpec {
    pub tip: KritaTip,
    /// Curve options by Krita id (`Size`, `Opacity`, `Rotation`, …).
    pub options: BTreeMap<String, KritaOption>,
    pub composite_op: String,
    /// "Build up" painting mode (every dab goes straight onto the layer).
    pub build_up: bool,
    pub isotropic_spacing: bool,
    pub scatter_x: bool,
    pub scatter_y: bool,
    pub sharpness_align: bool,
    pub sharpness_softness: i32,
    pub mirror_x: bool,
    pub mirror_y: bool,
    /// Dabs per second; 0 = airbrush off.
    pub airbrush_rate: f64,
    pub airbrush_ignore_spacing: bool,
    /// `plain`, `gradient`, `uniform_random`, `total_random`.
    pub color_source: String,
    /// 1..=5, Krita's dab precision.
    pub precision: u8,
    pub auto_precision: bool,
    pub texture: Option<KritaTexture>,
    pub smudge: Option<KritaSmudge>,
    pub masking: Option<KritaMasking>,
}

impl Default for KritaBrushSpec {
    fn default() -> Self {
        Self {
            tip: KritaTip::default(),
            options: BTreeMap::new(),
            composite_op: "normal".into(),
            build_up: false,
            isotropic_spacing: false,
            scatter_x: true,
            scatter_y: true,
            sharpness_align: true,
            sharpness_softness: 0,
            mirror_x: false,
            mirror_y: false,
            airbrush_rate: 0.0,
            airbrush_ignore_spacing: false,
            color_source: "plain".into(),
            precision: 5,
            auto_precision: false,
            texture: None,
            smudge: None,
            masking: None,
        }
    }
}

impl KritaBrushSpec {
    /// The "Pen Pressure" switch of the ordinary brush settings: size follows the pen or not.
    pub fn follow_pressure_switch(&mut self, on: bool) {
        let Some(size) = self.options.get_mut("Size") else { return };
        let follows = size.checked && size.use_curve && size.sensors.iter().any(|s| s.id == "pressure");
        if follows == on {
            return;
        }
        if on {
            if !(size.checked && size.use_curve) {
                size.sensors.clear();
            }
            size.checked = true;
            size.use_curve = true;
            size.sensors.push(KritaSensor {
                id: "pressure".into(),
                curve: String::new(),
                length: 0,
                periodic: false,
                angle_offset: 0.0,
                locked_angle: false,
                fan_corners: false,
                fan_corners_step: 0.0,
            });
        } else {
            size.sensors.retain(|s| s.id != "pressure");
            size.use_curve = !size.sensors.is_empty();
        }
    }
}
