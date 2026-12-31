//! Color math of libmypaint (`helpers.c`).

const EPSILON: f32 = 0.001;

const TO_RGB: [[f32; 10]; 3] = [
    [
        0.026595621, 0.049779426, 0.022449851, -0.21845369, -0.25689488, 0.44588172, 0.77236589, 0.19449876,
        0.014038158, 0.0076872645,
    ],
    [
        -0.032601673, -0.061021043, -0.052490001, 0.2066591, 0.57249634, 0.31783725, -0.021216624, -0.019387669,
        -0.0015213391, -0.00083518162,
    ],
    [
        0.33947547, 0.63540137, 0.7715208, 0.11322264, -0.055251113, -0.048222578, -0.012966666, -0.0015238145,
        -0.000094718949, -0.000051604595,
    ],
];
const RED: [f32; 10] = [
    0.0092813628, 0.009732627, 0.011254253, 0.015105579, 0.024797924, 0.083622586, 0.97786505, 1.0, 0.99996105,
    0.99999999,
];
const GREEN: [f32; 10] = [
    0.0028541274, 0.0039175897, 0.012132152, 0.74825921, 1.0, 0.86569594, 0.037477469, 0.02281679, 0.021747419,
    0.021384941,
];
const BLUE: [f32; 10] = [
    0.53705215, 0.5466464, 0.57550182, 0.25877883, 0.041709924, 0.012662639, 0.0074855931, 0.0067669006,
    0.0066997648, 0.0066762199,
];

pub type Spectrum = [f32; 10];

pub fn to_spectrum(rgb: [f32; 3]) -> Spectrum {
    let [r, g, b] = rgb.map(|v| v * (1.0 - EPSILON) + EPSILON);
    std::array::from_fn(|i| RED[i] * r + GREEN[i] * g + BLUE[i] * b)
}

pub fn from_spectrum(s: &Spectrum) -> [f32; 3] {
    TO_RGB.map(|row| {
        let sum: f32 = row.iter().zip(s).map(|(a, b)| a * b).sum();
        ((sum - EPSILON) / (1.0 - EPSILON)).clamp(0.0, 1.0)
    })
}

fn fast_log2(x: f32) -> f32 {
    let bits = x.to_bits();
    let m = f32::from_bits((bits & 0x007F_FFFF) | 0x3F00_0000);
    bits as f32 * 1.192_092_9e-7 - 124.225_52 - 1.498_030_3 * m - 1.725_88 / (0.352_088_7 + m)
}

fn fast_pow2(p: f32) -> f32 {
    let offset = if p < 0.0 { 1.0 } else { 0.0 };
    let p = p.max(-126.0);
    let z = p - p.trunc() + offset;
    f32::from_bits(((1u32 << 23) as f32 * (p + 121.274_06 + 27.728_024 / (4.842_525_5 - z) - 1.490_129_1 * z)) as u32)
}

/// Two paints mixed by their weighted geometric mean, `a` having the share `t`.
pub fn mix_spectra(a: &Spectrum, b: &Spectrum, t: f32) -> Spectrum {
    std::array::from_fn(|i| fast_pow2(fast_log2(a[i]) * t + fast_log2(b[i]) * (1.0 - t)))
}

/// `mix_colors()`: `a` with the share `t`, `paint` sets how much like pigment.
pub fn mix(a: [f32; 4], b: [f32; 4], t: f32, paint: f32) -> [f32; 4] {
    let rest = 1.0 - t;
    let share = if a[3] == 0.0 { 0.0 } else { t * a[3] / (a[3] + b[3] * rest) };
    let mut out = [0.0; 4];
    if paint > 0.0 {
        let s = mix_spectra(&to_spectrum([a[0], a[1], a[2]]), &to_spectrum([b[0], b[1], b[2]]), share);
        out[..3].copy_from_slice(&from_spectrum(&s));
    }
    if paint < 1.0 {
        for i in 0..3 {
            out[i] = out[i] * paint + (1.0 - paint) * (a[i] * t + b[i] * rest);
        }
    }
    out[3] = (t * a[3] + rest * b[3]).clamp(0.0, 1.0);
    out
}

fn hue([r, g, b]: [f32; 3], max: f32, delta: f32) -> f32 {
    let h = if r == max {
        (g - b) / delta
    } else if g == max {
        2.0 + (b - r) / delta
    } else {
        4.0 + (r - g) / delta
    };
    (h / 6.0).rem_euclid(1.0)
}

fn range(rgb: [f32; 3]) -> ([f32; 3], f32, f32) {
    let c = rgb.map(|v| v.clamp(0.0, 1.0));
    (c, c[0].max(c[1]).max(c[2]), c[0].min(c[1]).min(c[2]))
}

pub fn rgb_to_hsv(rgb: [f32; 3]) -> [f32; 3] {
    let (c, max, min) = range(rgb);
    let delta = max - min;
    if delta > 0.0001 { [hue(c, max, delta), delta / max, max] } else { [0.0, 0.0, max] }
}

pub fn hsv_to_rgb([h, s, v]: [f32; 3]) -> [f32; 3] {
    let (h, s, v) = ((h - h.floor()) * 6.0, s.clamp(0.0, 1.0), v.clamp(0.0, 1.0));
    [5.0, 3.0, 1.0].map(|n: f32| {
        let k = (n + h) % 6.0;
        v * (1.0 - s * k.min(4.0 - k).clamp(0.0, 1.0))
    })
}

pub fn rgb_to_hsl(rgb: [f32; 3]) -> [f32; 3] {
    let (c, max, min) = range(rgb);
    let (l, delta) = ((max + min) / 2.0, max - min);
    if delta == 0.0 {
        return [0.0, 0.0, l];
    }
    [hue(c, max, delta), delta / if l <= 0.5 { max + min } else { 2.0 - max - min }, l]
}

pub fn hsl_to_rgb([h, s, l]: [f32; 3]) -> [f32; 3] {
    let (h, s, l) = ((h - h.floor()) * 12.0, s.clamp(0.0, 1.0), l.clamp(0.0, 1.0));
    [0.0, 8.0, 4.0].map(|n: f32| {
        let k = (n + h) % 12.0;
        l - s * l.min(1.0 - l) * (k - 3.0).min(9.0 - k).clamp(-1.0, 1.0)
    })
}
