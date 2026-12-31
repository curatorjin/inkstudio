//! Settings of a MyPaint brush, by the names its `.myb` file uses.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// A base value plus curves that add to it, one per input (pressure, speed and so on).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct MyPaintSetting {
    pub base: f32,
    pub inputs: BTreeMap<String, Vec<[f32; 2]>>,
}

/// Size, opacity and hardness come from the ordinary brush fields.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct MyPaintBrushSpec {
    pub settings: BTreeMap<String, MyPaintSetting>,
}

macro_rules! names {
    ($($id:ident $text:literal $default:expr,)*) => {
        #[allow(non_camel_case_types, clippy::upper_case_acronyms)]
        #[derive(Clone, Copy, Debug)]
        #[repr(usize)]
        pub enum S { $($id,)* }
        pub const NAMES: &[&str] = &[$($text,)*];
        pub const DEFAULTS: &[f32] = &[$($default,)*];
    };
}

names! {
    OPAQUE "opaque" 1.0,
    OPAQUE_MULTIPLY "opaque_multiply" 0.0,
    OPAQUE_LINEARIZE "opaque_linearize" 0.9,
    RADIUS "radius_logarithmic" 2.0,
    HARDNESS "hardness" 0.8,
    SOFTNESS "softness" 0.0,
    ANTI_ALIASING "anti_aliasing" 1.0,
    DABS_PER_BASIC_RADIUS "dabs_per_basic_radius" 0.0,
    DABS_PER_ACTUAL_RADIUS "dabs_per_actual_radius" 2.0,
    DABS_PER_SECOND "dabs_per_second" 0.0,
    GRIDMAP_SCALE "gridmap_scale" 0.0,
    GRIDMAP_SCALE_X "gridmap_scale_x" 1.0,
    GRIDMAP_SCALE_Y "gridmap_scale_y" 1.0,
    RADIUS_BY_RANDOM "radius_by_random" 0.0,
    SPEED1_SLOWNESS "speed1_slowness" 0.04,
    SPEED2_SLOWNESS "speed2_slowness" 0.8,
    SPEED1_GAMMA "speed1_gamma" 4.0,
    SPEED2_GAMMA "speed2_gamma" 4.0,
    OFFSET_BY_RANDOM "offset_by_random" 0.0,
    OFFSET_Y "offset_y" 0.0,
    OFFSET_X "offset_x" 0.0,
    OFFSET_ANGLE "offset_angle" 0.0,
    OFFSET_ANGLE_ASC "offset_angle_asc" 0.0,
    OFFSET_ANGLE_VIEW "offset_angle_view" 0.0,
    OFFSET_ANGLE_2 "offset_angle_2" 0.0,
    OFFSET_ANGLE_2_ASC "offset_angle_2_asc" 0.0,
    OFFSET_ANGLE_2_VIEW "offset_angle_2_view" 0.0,
    OFFSET_ANGLE_ADJ "offset_angle_adj" 0.0,
    OFFSET_MULTIPLIER "offset_multiplier" 0.0,
    OFFSET_BY_SPEED "offset_by_speed" 0.0,
    OFFSET_BY_SPEED_SLOWNESS "offset_by_speed_slowness" 1.0,
    SLOW_TRACKING "slow_tracking" 0.0,
    SLOW_TRACKING_PER_DAB "slow_tracking_per_dab" 0.0,
    TRACKING_NOISE "tracking_noise" 0.0,
    CHANGE_COLOR_H "change_color_h" 0.0,
    CHANGE_COLOR_L "change_color_l" 0.0,
    CHANGE_COLOR_HSL_S "change_color_hsl_s" 0.0,
    CHANGE_COLOR_V "change_color_v" 0.0,
    CHANGE_COLOR_HSV_S "change_color_hsv_s" 0.0,
    SMUDGE "smudge" 0.0,
    // Brushes from before MyPaint 2 do not have this one and mix plainly.
    PAINT_MODE "paint_mode" 0.0,
    SMUDGE_TRANSPARENCY "smudge_transparency" 0.0,
    SMUDGE_LENGTH "smudge_length" 0.5,
    SMUDGE_LENGTH_LOG "smudge_length_log" 0.0,
    SMUDGE_BUCKET "smudge_bucket" 0.0,
    SMUDGE_RADIUS_LOG "smudge_radius_log" 0.0,
    ERASER "eraser" 0.0,
    STROKE_THRESHOLD "stroke_threshold" 0.0,
    STROKE_DURATION "stroke_duration_logarithmic" 4.0,
    STROKE_HOLDTIME "stroke_holdtime" 0.0,
    CUSTOM_INPUT "custom_input" 0.0,
    CUSTOM_INPUT_SLOWNESS "custom_input_slowness" 0.0,
    ELLIPTICAL_DAB_RATIO "elliptical_dab_ratio" 1.0,
    ELLIPTICAL_DAB_ANGLE "elliptical_dab_angle" 90.0,
    DIRECTION_FILTER "direction_filter" 2.0,
    LOCK_ALPHA "lock_alpha" 0.0,
    COLORIZE "colorize" 0.0,
    POSTERIZE "posterize" 0.0,
    POSTERIZE_NUM "posterize_num" 0.05,
    SNAP_TO_PIXEL "snap_to_pixel" 0.0,
    PRESSURE_GAIN "pressure_gain_log" 0.0,
}

pub const COUNT: usize = NAMES.len();

pub const INPUTS: [&str; 18] = [
    "pressure",
    "random",
    "stroke",
    "direction",
    "tilt_declination",
    "tilt_ascension",
    "speed1",
    "speed2",
    "custom",
    "direction_angle",
    "attack_angle",
    "tilt_declinationx",
    "tilt_declinationy",
    "gridmap_x",
    "gridmap_y",
    "viewzoom",
    "brush_radius",
    "barrel_rotation",
];

/// A setting ready to be calculated.
#[derive(Clone, Debug, Default)]
pub struct Mapping {
    pub base: f32,
    curves: Vec<(usize, Vec<[f32; 2]>)>,
}

impl Mapping {
    pub fn is_constant(&self) -> bool {
        self.curves.is_empty()
    }

    pub fn fixed(base: f32) -> Self {
        Self { base, curves: Vec::new() }
    }

    pub fn at(&self, inputs: &[f32; INPUTS.len()]) -> f32 {
        self.curves.iter().fold(self.base, |sum, (input, p)| {
            let x = inputs[*input];
            let mut i = 1;
            while i + 1 < p.len() && x > p[i][0] {
                i += 1;
            }
            let ([x0, y0], [x1, y1]) = (p[i - 1], p[i]);
            sum + if x0 == x1 || y0 == y1 { y0 } else { (y1 * (x - x0) + y0 * (x1 - x)) / (x1 - x0) }
        })
    }
}

impl MyPaintBrushSpec {
    pub fn mappings(&self) -> Vec<Mapping> {
        NAMES
            .iter()
            .zip(DEFAULTS)
            .map(|(name, default)| {
                let Some(s) = self.settings.get(*name) else { return Mapping::fixed(*default) };
                let curves = INPUTS
                    .iter()
                    .enumerate()
                    .filter_map(|(i, input)| s.inputs.get(*input).filter(|p| p.len() > 1).map(|p| (i, p.clone())))
                    .collect();
                Mapping { base: s.base, curves }
            })
            .collect()
    }
}
