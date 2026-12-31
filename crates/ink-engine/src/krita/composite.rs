//! Krita's 8-bit blending: the composite ops a brush can use, the alpha-darken pair and the
//! alpha-only ops of textures and masking brushes. Rounding follows `KoIntegerMaths.h`.

pub type Px = [u8; 4];

#[inline(always)]
pub fn mul(a: u32, b: u32) -> u32 {
    let c = a * b + 0x80;
    ((c >> 8) + c) >> 8
}
#[inline(always)]
pub fn mul3(a: u32, b: u32, c: u32) -> u32 {
    let t = a * b * c + 0x7F5B;
    ((t >> 7) + t) >> 16
}
#[inline(always)]
pub fn div(a: u32, b: u32) -> u32 {
    if b == 0 { 255 } else { (a * 255 + b / 2) / b }
}
/// From `a` to `b`.
#[inline(always)]
pub fn lerp(a: u32, b: u32, t: u32) -> u32 {
    let c = (b as i32 - a as i32) * t as i32 + 0x80;
    ((((c >> 8) + c) >> 8) + a as i32) as u8 as u32
}
#[inline(always)]
pub fn union(a: u32, b: u32) -> u32 {
    a + b - mul(a, b)
}
#[inline(always)]
fn inv(a: u32) -> u32 {
    255 - a
}
#[inline(always)]
fn clamp(v: i32) -> u32 {
    v.clamp(0, 255) as u32
}
/// Double 0..=1 to a byte.
#[inline(always)]
pub fn to_u8(v: f64) -> u8 {
    (v * 255.0 + 0.5).clamp(0.0, 255.0) as u8
}
/// Krita's table of byte values is in single precision.
fn re(v: u32) -> f64 {
    f64::from(v as f32 / 255.0)
}
fn un(v: f64) -> u32 {
    u32::from(to_u8(v))
}

type SepFn = fn(u32, u32) -> u32;
type HsxFn = fn([f32; 3], [f32; 3]) -> [f32; 3];

/// How a dab or a finished stroke lands on what is below.
#[derive(Clone, Copy)]
pub enum Op {
    Over,
    Erase,
    Behind,
    Greater,
    Copy,
    DestinationIn,
    DestinationAtop,
    CopyChannel(usize),
    Marker,
    /// The brightness of the source times what is below.
    Bumpmap,
    /// Adds the source by its alpha.
    AddSai,
    /// Whole pixels by chance.
    Dissolve,
    Sep(SepFn),
    Hsx(HsxFn),
}

// --- separable functions, (src, dst) ---

fn hard_light(s: u32, d: u32) -> u32 {
    if s == 127 {
        d
    } else if s > 127 {
        union(2 * s - 255, d)
    } else {
        mul(2 * s, d)
    }
}
fn burn(s: u32, d: u32) -> u32 {
    if d == 255 {
        255
    } else if s == 0 {
        0
    } else {
        255 - div(inv(d), s).min(255)
    }
}
fn dodge(s: u32, d: u32) -> u32 {
    if s == 255 { if d == 0 { 0 } else { 255 } } else { div(d, inv(s)).min(255) }
}
fn hard_mix_ps(s: u32, d: u32) -> u32 {
    if s + d > 255 { 255 } else { 0 }
}
fn hard_mix_softer(s: u32, d: u32) -> u32 {
    clamp(3 * d as i32 - 2 * inv(s) as i32)
}
fn vivid_light(s: u32, d: u32) -> u32 {
    if s < 127 {
        if s == 0 {
            return if d == 255 { 255 } else { 0 };
        }
        clamp(255 - (inv(d) * 255 / (2 * s)) as i32)
    } else if s == 255 {
        if d == 0 { 0 } else { 255 }
    } else {
        (d * 255 / (2 * inv(s))).min(255)
    }
}
fn hard_overlay(s: u32, d: u32) -> u32 {
    if d == 0 {
        0
    } else if s == 255 {
        255
    } else if s >= 127 {
        (d * 255 / (2 * inv(s))).min(255)
    } else {
        (d * 2 * s / 255).min(255)
    }
}
fn soft_light(s: u32, d: u32) -> u32 {
    let (s, d) = (re(s), re(d));
    un(if s > 0.5 { d + (2.0 * s - 1.0) * (d.sqrt() - d) } else { d - (1.0 - 2.0 * s) * d * (1.0 - d) })
}
fn soft_light_svg(s: u32, d: u32) -> u32 {
    let (s, d) = (re(s), re(d));
    un(if s > 0.5 {
        let k = if d > 0.25 { d.sqrt() } else { ((16.0 * d - 12.0) * d + 4.0) * d };
        d + (2.0 * s - 1.0) * (k - d)
    } else {
        d - (1.0 - 2.0 * s) * d * (1.0 - d)
    })
}
fn gamma_dark(s: u32, d: u32) -> u32 {
    if d == 0 || d == 255 {
        d
    } else if s == 0 {
        0
    } else {
        un(re(d).powf(1.0 / re(s)))
    }
}
fn gamma_light(s: u32, d: u32) -> u32 {
    if d == 0 || d == 255 { d } else { un(re(d).powf(re(s))) }
}
fn parallel(s: u32, d: u32) -> u32 {
    if s == 0 || d == 0 { 0 } else { (510 * 255 / (div(255, d) + div(255, s))).min(255) }
}
fn arc_tangent(s: u32, d: u32) -> u32 {
    un(2.0 * re(s).atan2(re(d)) / std::f64::consts::PI)
}
fn glow(s: u32, d: u32) -> u32 {
    if d == 255 { 255 } else { div(mul(s, s), inv(d)).min(255) }
}
fn heat(s: u32, d: u32) -> u32 {
    if s == 255 {
        255
    } else if d == 0 {
        0
    } else {
        255 - div(mul(inv(s), inv(s)), d).min(255)
    }
}
fn helow(s: u32, d: u32) -> u32 {
    if hard_mix_ps(s, d) == 255 {
        heat(s, d)
    } else if s == 0 {
        0
    } else {
        glow(s, d)
    }
}
fn frect(s: u32, d: u32) -> u32 {
    if hard_mix_ps(s, d) == 255 {
        heat(d, s)
    } else if d == 0 {
        0
    } else {
        glow(d, s)
    }
}
fn gleat(s: u32, d: u32) -> u32 {
    if d == 255 {
        255
    } else if hard_mix_ps(s, d) == 255 {
        glow(s, d)
    } else {
        heat(s, d)
    }
}
fn allanon(s: u32, d: u32) -> u32 {
    (s + d) * 127 / 255
}
fn interpolation(s: u32, d: u32) -> u32 {
    use std::f64::consts::PI;
    if s == 0 && d == 0 { 0 } else { un(0.5 - 0.25 * (PI * re(s)).cos() - 0.25 * (PI * re(d)).cos()) }
}
fn penumbra_b(s: u32, d: u32) -> u32 {
    if d == 255 {
        255
    } else if d + s < 255 {
        dodge(d, s) / 2
    } else if s == 0 {
        0
    } else {
        255 - (div(inv(d), s) / 2).min(255)
    }
}
fn penumbra_d(s: u32, d: u32) -> u32 {
    if d == 255 { 255 } else { arc_tangent(s, inv(d)) }
}
fn super_light(s: u32, d: u32) -> u32 {
    let (s, d) = (re(s), re(d));
    const P: f64 = 2.875;
    un(if s < 0.5 {
        1.0 - ((1.0 - d).powf(P) + (1.0 - 2.0 * s).powf(P)).powf(1.0 / P)
    } else {
        (d.powf(P) + (2.0 * s - 1.0).powf(P)).powf(1.0 / P)
    })
}
fn fog_lighten(s: u32, d: u32) -> u32 {
    let (s, d) = (re(s), re(d));
    un(if s < 0.5 {
        1.0 - (1.0 - s) * s - (1.0 - d) * (1.0 - s)
    } else {
        s - (1.0 - d) * (1.0 - s) + (1.0 - s).powi(2)
    })
}
fn fog_darken(s: u32, d: u32) -> u32 {
    let (s, d) = (re(s), re(d));
    un(if s < 0.5 { (1.0 - s) * s + s * d } else { s * d + s - s * s })
}
fn easy_dodge(s: u32, d: u32) -> u32 {
    if s == 255 { 255 } else { un(re(d).powf((1.0 - re(s)) * 1.039_999_999)) }
}
fn easy_burn(s: u32, d: u32) -> u32 {
    let s = if s == 255 { 0.999_999_999_999 } else { re(s) };
    un(1.0 - (1.0 - s).powf(re(d) * 1.039_999_999))
}

/// Krita's floating point `mod`.
fn fmod(a: f64, b: f64) -> f64 {
    let b = b + f64::EPSILON;
    a - (a / b).floor() * b
}
fn divisive_modulo(s: f64, d: f64) -> f64 {
    fmod(d * (1.0 / if s == 0.0 { f64::EPSILON } else { s }), 1.0)
}
fn divisive_modulo_continuous(s: u32, d: u32) -> u32 {
    if d == 0 {
        return 0;
    }
    let (s, d) = (re(s), re(d));
    if s == 0.0 {
        // Krita returns the fraction itself as a byte here.
        return divisive_modulo(s, d) as u32;
    }
    let v = divisive_modulo(s, d);
    un(if (d / s).ceil() as i64 % 2 != 0 { v } else { 1.0 - v })
}
fn modulo_shift(s: f64, d: f64) -> f64 {
    if s == 1.0 && d == 0.0 { 0.0 } else { fmod(d + s, 1.0) }
}
fn modulo_shift_continuous(s: u32, d: u32) -> u32 {
    let (s, d) = (re(s), re(d));
    if s == 1.0 && d == 0.0 {
        return 255;
    }
    let v = modulo_shift(s, d);
    un(if (d + s).ceil() as i64 % 2 != 0 || d == 0.0 { v } else { 1.0 - v })
}

fn separable(id: &str) -> Option<SepFn> {
    Some(match id {
        "overlay" => |s, d| hard_light(d, s),
        "hard_light" => hard_light,
        "grain_merge" => |s, d| clamp(d as i32 + s as i32 - 127),
        "grain_extract" => |s, d| clamp(d as i32 - s as i32 + 127),
        "hard mix" => |s, d| if d > 127 { dodge(s, d) } else { burn(s, d) },
        "hard_mix_photoshop" => hard_mix_ps,
        "hard_mix_softer_photoshop" => hard_mix_softer,
        "geometric_mean" => |s, d| un((re(d) * re(s)).sqrt()),
        "parallel" => parallel,
        "allanon" => allanon,
        "hard overlay" => hard_overlay,
        "interpolation" => interpolation,
        "interpolation 2x" => |s, d| {
            let v = interpolation(s, d);
            interpolation(v, v)
        },
        "penumbra a" => |s, d| penumbra_b(d, s),
        "penumbra b" => penumbra_b,
        "penumbra c" => |s, d| penumbra_d(d, s),
        "penumbra d" => penumbra_d,
        "screen" => union,
        "dodge" => dodge,
        "linear_dodge" | "add" => |s, d| (s + d).min(255),
        "lighten" => |s, d| s.max(d),
        "soft_light_ifs_illusions" => |s, d| un(re(d).powf(2f64.powf(2.0 * (0.5 - re(s))))),
        "soft_light_pegtop_delphi" => |s, d| (mul(d, union(s, d)) + mul(mul(s, d), inv(d))).min(255),
        "soft_light" => soft_light,
        "soft_light_svg" => soft_light_svg,
        "gamma_light" => gamma_light,
        "gamma_illumination" => |s, d| inv(gamma_dark(inv(s), inv(d))),
        "vivid_light" => vivid_light,
        "flat_light" => |s, d| {
            if s == 0 {
                0
            } else if hard_mix_ps(inv(s), d) == 255 {
                penumbra_b(s, d)
            } else {
                penumbra_b(d, s)
            }
        },
        "pin_light" => |s, d| (d.min(2 * s) as i32).max(2 * s as i32 - 255) as u32,
        "linear light" => |s, d| clamp((2 * s + d) as i32 - 255),
        "pnorm_a" => |s, d| {
            let p = 7.0 / 3.0;
            (f64::from(d).powf(p) + f64::from(s).powf(p)).powf(1.0 / p).min(255.0) as u32
        },
        "pnorm_b" => |s, d| (f64::from(d).powi(4) + f64::from(s).powi(4)).powf(0.25).min(255.0) as u32,
        "super_light" => super_light,
        "tint_ifs_illusions" => |s, d| un(re(s) * (1.0 - re(d)) + re(d).sqrt()),
        "fog_lighten_ifs_illusions" => fog_lighten,
        "easy dodge" => easy_dodge,
        "burn" => burn,
        "linear_burn" => |s, d| clamp((s + d) as i32 - 255),
        "darken" => |s, d| s.min(d),
        "gamma_dark" => gamma_dark,
        "shade_ifs_illusions" => |s, d| un(1.0 - ((1.0 - re(d)) * re(s) + (1.0 - re(s)).sqrt())),
        "fog_darken_ifs_illusions" => fog_darken,
        "easy burn" => easy_burn,
        "subtract" => |s, d| d.saturating_sub(s),
        "inverse_subtract" => |s, d| d.saturating_sub(inv(s)),
        "multiply" => mul,
        "divide" => |s, d| {
            if d == 0 {
                0
            } else if s == 0 {
                255
            } else {
                div(d, s).min(255)
            }
        },
        "arc_tangent" => arc_tangent,
        "diff" | "equivalence" => |s, d| s.abs_diff(d),
        "exclusion" => |s, d| clamp((d + s) as i32 - 2 * mul(s, d) as i32),
        "additive_subtractive" => |s, d| un((re(d).sqrt() - re(s).sqrt()).abs()),
        "negation" => |s, d| (255 - (255 - s as i32 - d as i32).abs()) as u32,
        "reflect" => |s, d| glow(d, s),
        "glow" => glow,
        "freeze" => |s, d| heat(d, s),
        "heat" => heat,
        "glow_heat" => gleat,
        "heat_glow" => helow,
        "reflect_freeze" => |s, d| gleat(d, s),
        "freeze_reflect" => frect,
        "heat_glow_freeze_reflect_hybrid" => |s, d| allanon(frect(s, d), helow(s, d)),
        "xor" => |s, d| s ^ d,
        "or" => |s, d| s | d,
        "and" => |s, d| s & d,
        "nand" => |s, d| inv(s & d),
        "nor" => |s, d| inv(s | d),
        "xnor" => |s, d| inv(s ^ d),
        "converse" => |s, d| inv(s) | d,
        "not_converse" => |s, d| s & inv(d),
        "implication" => |s, d| s | inv(d),
        "not_implication" => |s, d| inv(s) & d,
        "modulo" => |s, d| d % (s + 1),
        "modulo_continuous" => |s, d| mul(divisive_modulo_continuous(s, d), s),
        "divisive_modulo" => |s, d| un(divisive_modulo(re(s), re(d))),
        "divisive_modulo_continuous" => divisive_modulo_continuous,
        "modulo_shift" => |s, d| un(modulo_shift(re(s), re(d))),
        "modulo_shift_continuous" => modulo_shift_continuous,
        _ => return None,
    })
}

// --- hue/saturation/lightness family ---

fn max3(c: [f32; 3]) -> f32 {
    c[0].max(c[1]).max(c[2])
}
fn min3(c: [f32; 3]) -> f32 {
    c[0].min(c[1]).min(c[2])
}

const HSY: u8 = 0;
const HSI: u8 = 1;
const HSL: u8 = 2;
const HSV: u8 = 3;

fn light<const T: u8>(c: [f32; 3]) -> f32 {
    match T {
        HSY => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2],
        HSI => (c[0] + c[1] + c[2]) / 3.0,
        HSL => (max3(c) + min3(c)) * 0.5,
        _ => max3(c),
    }
}
fn sat<const T: u8>(c: [f32; 3]) -> f32 {
    let (hi, lo) = (max3(c), min3(c));
    match T {
        HSY => hi - lo,
        HSI if hi - lo > f32::EPSILON => 1.0 - lo / light::<T>(c),
        HSL => {
            let d = 1.0 - (hi + lo - 1.0).abs();
            if d > f32::EPSILON { (hi - lo) / d } else { 0.0 }
        }
        HSV if hi > f32::EPSILON => (hi - lo) / hi,
        _ => 0.0,
    }
}
fn add_light<const T: u8>(c: [f32; 3], d: f32) -> [f32; 3] {
    let mut c = c.map(|v| v + d);
    let (l, n, x) = (light::<T>(c), min3(c), max3(c));
    if n < 0.0 {
        c = if l <= 1e-5 || l - n < f32::EPSILON { [0.0; 3] } else { c.map(|v| l + (v - l) * l / (l - n)) };
    }
    if x > 1.0 {
        c = if l > 1.0 || x - l < f32::EPSILON {
            if T == HSV { c.map(|v| v.min(1.0)) } else { [1.0; 3] }
        } else {
            c.map(|v| l + (v - l) * (1.0 - l) / (x - l))
        };
    }
    c
}
fn set_light<const T: u8>(c: [f32; 3], l: f32) -> [f32; 3] {
    add_light::<T>(c, l - light::<T>(c))
}
fn set_sat(c: [f32; 3], s: f32) -> [f32; 3] {
    let (hi, lo) = (max3(c), min3(c));
    if hi - lo > 0.0 { c.map(|v| (v - lo) * s / (hi - lo)) } else { [0.0; 3] }
}
fn with_sat<const T: u8>(base: [f32; 3], s: f32, l: f32) -> [f32; 3] {
    set_light::<T>(set_sat(base, s), l)
}

fn hsx<const T: u8>(kind: &str) -> Option<HsxFn> {
    Some(match kind {
        "color" => |s, d| set_light::<T>(s, light::<T>(d)),
        "hue" => |s, d| with_sat::<T>(s, sat::<T>(d), light::<T>(d)),
        "saturation" => |s, d| with_sat::<T>(d, sat::<T>(s), light::<T>(d)),
        "inc_saturation" => |s, d| {
            let k = sat::<T>(d);
            with_sat::<T>(d, k + (1.0 - k) * sat::<T>(s), light::<T>(d))
        },
        "dec_saturation" => |s, d| with_sat::<T>(d, sat::<T>(d) * sat::<T>(s), light::<T>(d)),
        "light" => |s, d| set_light::<T>(d, light::<T>(s)),
        "inc_light" => |s, d| add_light::<T>(d, light::<T>(s)),
        "dec_light" => |s, d| add_light::<T>(d, light::<T>(s) - 1.0),
        _ => return None,
    })
}

/// The light modes: `limit` = the product that gives full brightness, `glare` = growth above it.
fn lambert(s: [f32; 3], d: [f32; 3], limit: f64, glare: f64) -> [f32; 3] {
    add_light::<HSI>(
        std::array::from_fn(|i| {
            let t = f64::from((f64::from(s[i] * d[i]) * limit) as f32);
            (if t > 1.0 { 1.0 + (t - 1.0) * (t - 1.0) * glare } else { t }) as f32
        }),
        0.0,
    )
}

/// Reoriented normal mapping.
fn combine_normal(s: [f32; 3], d: [f32; 3]) -> [f32; 3] {
    if s[2] <= 1e-6 {
        return d;
    }
    let t = [2.0 * s[0] - 1.0, 2.0 * s[1] - 1.0, 2.0 * s[2]];
    let u = [1.0 - 2.0 * d[0], 1.0 - 2.0 * d[1], 2.0 * d[2] - 1.0];
    let k = (t[0] * u[0] + t[1] * u[1] + t[2] * u[2]) / t[2];
    let r: [f32; 3] = std::array::from_fn(|i| t[i] * k - u[i]);
    let len = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
    if len <= 1e-6 {
        return d;
    }
    let n = 1.0 / len.sqrt();
    r.map(|v| v * n * 0.5 + 0.5)
}

fn hsx_by_id(id: &str) -> Option<HsxFn> {
    Some(match id {
        "tint" => |s, d| {
            let l = light::<HSY>(d);
            s.map(|v| l + v * (1.0 - l))
        },
        "lambert_lighting" => |s, d| lambert(s, d, 1.0 / 0.215_686, 0.019_25),
        "lambert_lighting_gamma2.2" => |s, d| lambert(s, d, 2.0, 0.4),
        "tangent_normalmap" => |s, d| [s[0] + d[0] - 0.5, s[1] + d[1] - 0.5, s[2] + d[2] - 1.0],
        "combine_normal" => combine_normal,
        "darker color" => |s, d| if light::<HSY>(d) > light::<HSY>(s) { s } else { d },
        "lighter color" => |s, d| if light::<HSY>(d) < light::<HSY>(s) { s } else { d },
        "luminize" => return hsx::<HSY>("light"),
        "inc_luminosity" => return hsx::<HSY>("inc_light"),
        "dec_luminosity" => return hsx::<HSY>("dec_light"),
        "intensity" => return hsx::<HSI>("light"),
        "inc_intensity" => return hsx::<HSI>("inc_light"),
        "dec_intensity" => return hsx::<HSI>("dec_light"),
        "lightness" => return hsx::<HSL>("light"),
        "inc_lightness" => return hsx::<HSL>("inc_light"),
        "dec_lightness" => return hsx::<HSL>("dec_light"),
        "value" => return hsx::<HSV>("light"),
        "inc_value" => return hsx::<HSV>("inc_light"),
        "dec_value" => return hsx::<HSV>("dec_light"),
        _ => {
            return if let Some(k) = id.strip_suffix("_hsi") {
                hsx::<HSI>(k)
            } else if let Some(k) = id.strip_suffix("_hsl") {
                hsx::<HSL>(k)
            } else if let Some(k) = id.strip_suffix("_hsv") {
                hsx::<HSV>(k)
            } else {
                hsx::<HSY>(id)
            }
        }
    })
}

impl Op {
    pub fn parse(id: &str) -> Option<Self> {
        Some(match id {
            "normal" | "alphadarken" => Self::Over,
            "erase" => Self::Erase,
            "behind" => Self::Behind,
            "greater" => Self::Greater,
            "copy" => Self::Copy,
            "destination-in" => Self::DestinationIn,
            "destination-atop" => Self::DestinationAtop,
            "marker" => Self::Marker,
            "bumpmap" => Self::Bumpmap,
            "luminosity_sai" => Self::AddSai,
            "dissolve" => Self::Dissolve,
            "copy_red" => Self::CopyChannel(0),
            "copy_green" => Self::CopyChannel(1),
            "copy_blue" => Self::CopyChannel(2),
            _ => separable(id).map(Self::Sep).or_else(|| hsx_by_id(id).map(Self::Hsx))?,
        })
    }

    /// Clears or fades the layer where the stroke has no paint.
    pub fn changes_surroundings(self) -> bool {
        matches!(self, Self::Copy | Self::DestinationIn | Self::DestinationAtop)
    }

    /// Blends one pixel; `opacity` 0..=1, `mask` = selection.
    #[inline(always)]
    pub fn apply(self, src: Px, dst: &mut Px, mask: u8, opacity: f32, alpha_locked: bool) {
        let old_alpha = dst[3];
        match self {
            Self::Over => return over(src, dst, mask, opacity, alpha_locked),
            Self::Copy => return copy(src, dst, mask, opacity, alpha_locked),
            _ => {}
        }
        let op = u32::from(to_u8(f64::from(opacity)));
        let sa = mul3(u32::from(src[3]), u32::from(mask), op);
        let da = u32::from(dst[3]);
        let s = [u32::from(src[0]), u32::from(src[1]), u32::from(src[2])];
        let d = [u32::from(dst[0]), u32::from(dst[1]), u32::from(dst[2])];
        let put = |dst: &mut Px, c: [u32; 3], a: u32| {
            *dst = [c[0].min(255) as u8, c[1].min(255) as u8, c[2].min(255) as u8, a as u8];
        };
        match self {
            Self::Erase => {
                let k = mul(u32::from(src[3]), mul(u32::from(mask), op));
                dst[3] = mul(inv(k), da) as u8;
            }
            Self::Behind => {
                if da < 255 && sa > 0 {
                    let na = union(da, sa);
                    let c = if da == 0 { s } else { std::array::from_fn(|i| div(lerp(mul(s[i], sa), d[i], da), na)) };
                    put(dst, c, na);
                }
            }
            Self::Greater => {
                if da < 255 && sa > 0 {
                    let (fa, fs) = (da as f32 / 255.0, sa as f32 / 255.0);
                    let w = 1.0 / (1.0 + (-40.0 * (fa - fs)).exp());
                    let a = (fa * w + fs * (1.0 - w)).clamp(0.0, 1.0).max(fa);
                    let fake = 1.0 - (1.0 - a) / (1.0 - fa + 1e-16);
                    let na = un(f64::from(a));
                    if na > 0 {
                        let t = un(f64::from(fake));
                        let c = if da == 0 { s } else { std::array::from_fn(|i| div(lerp(mul(d[i], da), s[i], t), na)) };
                        put(dst, c, na);
                    }
                }
            }
            Self::DestinationIn => dst[3] = mul(da, sa) as u8,
            Self::DestinationAtop => {
                if src[3] > 0 {
                    let c = if da == 0 { s } else { std::array::from_fn(|i| lerp(s[i], d[i], da)) };
                    put(dst, c, sa);
                } else {
                    dst[3] = 0;
                }
            }
            Self::CopyChannel(i) => {
                if sa > 0 && da > 0 {
                    dst[i] = lerp(d[i], s[i], sa) as u8;
                }
            }
            Self::Marker => {
                let m = mul(u32::from(mask), u32::from(src[3]));
                let sa = mul(m, op);
                let c = if da == 0 {
                    s
                } else {
                    let t = div(sa, da).min(255);
                    std::array::from_fn(|i| lerp(d[i], s[i], t))
                };
                put(dst, c, if op > da { lerp(da, op, m) } else { da });
            }
            Self::Bumpmap => {
                let k = mul3(u32::from(src[3].min(dst[3])), u32::from(mask), op);
                if k > 0 {
                    let gray = (306.0 * f64::from(s[0]) + 601.0 * f64::from(s[1]) + 117.0 * f64::from(s[2])) / 1024.0;
                    put(dst, std::array::from_fn(|i| lerp(d[i], (gray * f64::from(d[i]) / 255.0 + 0.5) as u32, k)), da);
                }
            }
            Self::AddSai => {
                let na = union(sa, da);
                if if alpha_locked { da != 0 } else { na != 0 } {
                    put(dst, std::array::from_fn(|i| un(f64::from(re(s[i]) as f32 * re(sa) as f32 + re(d[i]) as f32))), na);
                }
            }
            Self::Dissolve => {
                if sa != 0 && chance() <= sa {
                    put(dst, s, 255);
                }
            }
            Self::Sep(f) => {
                if sa == 0 {
                    return;
                }
                if alpha_locked {
                    if da != 0 {
                        put(dst, std::array::from_fn(|i| lerp(d[i], f(s[i], d[i]), sa)), da);
                    }
                    return;
                }
                if da == 0 {
                    put(dst, s, sa);
                } else if da == 255 {
                    put(dst, std::array::from_fn(|i| lerp(d[i], f(s[i], d[i]), sa)), 255);
                } else if sa == 255 {
                    put(dst, std::array::from_fn(|i| lerp(s[i], f(s[i], d[i]), da)), 255);
                } else {
                    let na = union(sa, da);
                    put(dst, std::array::from_fn(|i| div(blend(s[i], sa, d[i], da, f(s[i], d[i])), na)), na);
                }
            }
            Self::Hsx(f) => {
                if sa == 0 {
                    return;
                }
                let fr = |c: [u32; 3]| c.map(|v| v as f32 / 255.0);
                let r = f(fr(s), fr(d)).map(|v| un(f64::from(v)));
                if alpha_locked {
                    if da != 0 {
                        put(dst, std::array::from_fn(|i| lerp(d[i], r[i], sa)), da);
                    }
                    return;
                }
                let na = union(sa, da);
                if na != 0 {
                    put(dst, std::array::from_fn(|i| div(blend(s[i], sa, d[i], da, r[i]), na)), na);
                }
            }
            Self::Over | Self::Copy => {}
        }
        if alpha_locked {
            dst[3] = old_alpha;
        }
    }
}

/// A byte for `Op::Dissolve`.
fn chance() -> u32 {
    use std::cell::Cell;
    thread_local!(static STATE: Cell<u32> = const { Cell::new(0x9E37_79B9) });
    STATE.with(|c| {
        let mut x = c.get();
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        c.set(x);
        x >> 24
    })
}

#[inline(always)]
fn blend(s: u32, sa: u32, d: u32, da: u32, r: u32) -> u32 {
    (mul3(inv(sa), da, d) + mul3(inv(da), sa, s) + mul3(sa, da, r)).min(255)
}

#[inline(always)]
fn over(src: Px, dst: &mut Px, mask: u8, opacity: f32, alpha_locked: bool) {
    let sa = f32::from(src[3]) * opacity * f32::from(mask) / 255.0;
    if sa <= 0.0 {
        return;
    }
    let da = f32::from(dst[3]);
    let (k, na) = if alpha_locked {
        if dst[3] == 0 {
            return;
        }
        (sa / 255.0, da)
    } else if dst[3] == 255 {
        (sa / 255.0, 255.0)
    } else if dst[3] == 0 {
        *dst = [src[0], src[1], src[2], sa.round_ties_even() as u8];
        return;
    } else {
        let na = da + (255.0 - da) * sa / 255.0;
        (sa / na, na)
    };
    for i in 0..3 {
        let (s, d) = (f32::from(src[i]), f32::from(dst[i]));
        dst[i] = (d + (s - d) * k).round_ties_even() as u8;
    }
    dst[3] = na.round_ties_even() as u8;
}

#[inline(always)]
fn copy(src: Px, dst: &mut Px, mask: u8, opacity: f32, alpha_locked: bool) {
    let k = opacity * f32::from(mask) / 255.0;
    if k <= 0.0 {
        return;
    }
    if k >= 1.0 {
        *dst = [src[0], src[1], src[2], if alpha_locked { dst[3] } else { src[3] }];
        return;
    }
    let (sa, da) = (f32::from(src[3]), f32::from(dst[3]));
    let na = da + (sa - da) * k;
    if na > 0.0 {
        for i in 0..3 {
            let (s, d) = (f32::from(src[i]) * sa, f32::from(dst[i]) * da);
            dst[i] = ((d + (s - d) * k) / na).round_ties_even().clamp(0.0, 255.0) as u8;
        }
    }
    if !alpha_locked {
        dst[3] = na.round_ties_even() as u8;
    }
}

/// "Creamy" alpha darken: dabs of one stroke pile up to the stroke's opacity, not beyond.
#[inline(always)]
pub fn alpha_darken(src: Px, dst: &mut Px, opacity: f32, flow: f32, average: f32) {
    if src[3] == 0 && dst[3] == 0 {
        return;
    }
    let msk = f32::from(src[3]) / 255.0;
    let sa = msk * opacity;
    let da = f32::from(dst[3]) / 255.0;
    if dst[3] == 0 {
        dst[..3].copy_from_slice(&src[..3]);
    } else {
        for i in 0..3 {
            let (s, d) = (f32::from(src[i]), f32::from(dst[i]));
            dst[i] = (d + (s - d) * sa).round_ties_even() as u8;
        }
    }
    let full = if average > opacity {
        if average > da { sa + (average - sa) * (da / average) } else { da }
    } else if opacity > da {
        da + (opacity - da) * msk
    } else {
        da
    };
    let a = if flow >= 1.0 { full } else { da + (full - da) * flow };
    dst[3] = (a * 255.0).round_ties_even() as u8;
}

/// The same on the masking stroke (`[gray, alpha]`), where Krita uses its integer version.
#[inline(always)]
pub fn alpha_darken_gray(src: [u8; 2], dst: &mut [u8; 2], opacity: f32, flow: f32, average: f32) {
    let q = |v: f32| u32::from(to_u8(f64::from(v)));
    let (op, fl, avg) = (q(opacity), q(flow), q(average));
    let (m, da) = (u32::from(src[1]), u32::from(dst[1]));
    let sa = mul(m, op);
    dst[0] = if da == 0 { src[0] } else { lerp(u32::from(dst[0]), u32::from(src[0]), sa) as u8 };
    let full = if avg > op {
        if avg > da { lerp(sa, avg, div(da, avg)) } else { da }
    } else if op > da {
        lerp(da, op, m)
    } else {
        da
    };
    dst[1] = (if fl == 255 { full } else { lerp(da, full, fl) }) as u8;
}

/// `KisMaskingBrushCompositeOp`: how a texture or masking brush cuts the dab's alpha.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MaskOp {
    Multiply,
    Darken,
    Overlay,
    Dodge,
    Burn,
    LinearDodge,
    LinearBurn,
    HardMix,
    HardMixSofter,
    Subtract,
    Height,
    LinearHeight,
    HeightPs,
    LinearHeightPs,
}

impl MaskOp {
    /// By Krita's composite op id (masking brushes).
    pub fn parse(id: &str) -> Option<Self> {
        Some(match id {
            "multiply" => Self::Multiply,
            "darken" => Self::Darken,
            "overlay" => Self::Overlay,
            "dodge" => Self::Dodge,
            "burn" => Self::Burn,
            "linear_dodge" => Self::LinearDodge,
            "linear_burn" => Self::LinearBurn,
            "hard_mix_photoshop" => Self::HardMix,
            "hard_mix_softer_photoshop" => Self::HardMixSofter,
            "subtract" => Self::Subtract,
            _ => return None,
        })
    }

    /// By `TexturingMode` index. Lightness and gradient modes are handled elsewhere.
    pub fn from_texturing_mode(mode: u8) -> Self {
        match mode {
            0 => Self::Multiply,
            4 => Self::Darken,
            5 => Self::Overlay,
            6 => Self::Dodge,
            7 => Self::Burn,
            8 => Self::LinearDodge,
            9 => Self::LinearBurn,
            10 => Self::HardMix,
            11 => Self::HardMixSofter,
            12 => Self::Height,
            13 => Self::LinearHeight,
            14 => Self::HeightPs,
            15 => Self::LinearHeightPs,
            _ => Self::Subtract,
        }
    }

    /// New alpha from mask `s` and alpha `d`; `strength` = (value, soft texturing).
    #[inline(always)]
    pub fn apply(self, s: u8, d: u8, strength: Option<(f64, bool)>) -> u8 {
        let (s, d) = (u32::from(s), u32::from(d));
        // Full strength without a strength option leaves both operands alone.
        let (k, soft) = match strength {
            Some((v, soft)) => (u32::from(to_u8(v)), soft),
            None => (255, false),
        };
        let i = 255 - k;
        let raised = |s: u32| if soft { union(s, i) } else { s };
        let faded = |s: u32| if soft { mul(s, k) } else { s };
        let dd = if strength.is_some() && !soft { mul(d, k) } else { d };
        let bound = |v: i64| v.clamp(0, 255) as u32;
        let r = match self {
            Self::Multiply => {
                if strength.is_some() && !soft {
                    mul3(s, d, k)
                } else {
                    mul(raised(s), d)
                }
            }
            Self::Darken => raised(s).min(dd),
            Self::Overlay => hard_light(dd, raised(s)),
            Self::Dodge => dodge(faded(s), dd),
            Self::Burn => burn(raised(s), dd),
            Self::LinearDodge => {
                if d == 0 {
                    0
                } else {
                    (faded(s) + dd).min(255)
                }
            }
            Self::LinearBurn => (raised(s) + dd).saturating_sub(255),
            Self::HardMix => {
                let h = hard_mix_ps(raised(s), dd);
                if soft { mul(h, union(d, k)) } else { h }
            }
            Self::HardMixSofter => hard_mix_softer(faded(s), dd),
            Self::Subtract => {
                if soft {
                    d.saturating_sub(mul(s, k))
                } else {
                    d.saturating_sub(s + i)
                }
            }
            Self::Height | Self::LinearHeight => {
                let k = u32::from(to_u8(0.99 * strength.map_or(1.0, |v| v.0)));
                let i = 255 - k;
                let lifted = i64::from(div(d, i));
                if self == Self::Height {
                    bound(lifted - i64::from(if soft { mul(s, k) } else { s + i }))
                } else {
                    let (m, s) = if soft { (lifted, mul(s, k)) } else { (lifted - i64::from(i), s) };
                    bound((m * i64::from(inv(s)) / 255).max(m - i64::from(s)))
                }
            }
            Self::HeightPs | Self::LinearHeightPs => {
                let weight = if soft { 9 * k } else { 10 * k };
                let m = i64::from(d * weight / 255 + if soft { d } else { 0 });
                let s = faded(s);
                let height = m - i64::from(s);
                bound(if self == Self::HeightPs { height } else { height.max(m * i64::from(inv(s)) / 255) })
            }
        };
        r as u8
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_mode_keeps_transparent_sources_out() {
        for id in ["normal", "erase", "behind", "multiply", "overlay", "color", "luminize", "greater", "dodge"] {
            let op = Op::parse(id).unwrap();
            let mut px = [10, 200, 30, 180];
            op.apply([255, 0, 0, 0], &mut px, 255, 1.0, false);
            assert_eq!(px, [10, 200, 30, 180], "{id}");
        }
        assert!(Op::parse("no such mode").is_none());
    }

    #[test]
    fn alpha_darken_stops_at_the_stroke_opacity() {
        let mut px = [0; 4];
        for _ in 0..50 {
            alpha_darken([9, 9, 9, 255], &mut px, 0.5, 1.0, 0.5);
        }
        assert_eq!(px, [9, 9, 9, 128]);
    }
}
