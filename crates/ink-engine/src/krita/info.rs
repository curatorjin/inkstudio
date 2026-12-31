//! Pen state along the stroke, dab spacing and the sensors (`KisPaintInformation`,
//! `KisDistanceInformation`, `KisCurveOption`).

use super::curve::{lookup, CubicCurve};
use super::spec::{KritaOption, KritaSensor};
use std::collections::HashMap;
use std::f64::consts::PI;

/// One pen sample.
#[derive(Debug, Clone, Copy, Default)]
pub struct PenPoint {
    pub x: f64,
    pub y: f64,
    pub pressure: f64,
    /// Degrees, -60..=60 like Krita.
    pub x_tilt: f64,
    pub y_tilt: f64,
    /// Barrel rotation in degrees.
    pub rotation: f64,
    pub tangential: f64,
    /// Milliseconds since the stroke began.
    pub time: f64,
    /// 0..=1.
    pub speed: f64,
    /// Edited line of a vector layer: how much thicker (from -1) and fainter (0 to 1) it is here.
    pub grow: f64,
    pub fade: f64,
}

pub fn normalize_angle(mut a: f64) -> f64 {
    if a < 0.0 {
        a = 2.0 * PI + a % (2.0 * PI);
    }
    if a >= 2.0 * PI { a % (2.0 * PI) } else { a }
}

/// `shortestAngularDistance` in radians.
pub fn shortest_angle(a: f64, b: f64) -> f64 {
    let d = (a - b).abs() % (2.0 * PI);
    if d > PI { 2.0 * PI - d } else { d }
}

/// `incrementInDirection`: moves `a` by `inc` towards `dir` along the short way.
pub fn step_towards(a: f64, inc: f64, dir: f64) -> f64 {
    let (b1, b2) = (a + inc, a - inc);
    if shortest_angle(b1, dir) < shortest_angle(b2, dir) { b1 } else { b2 }
}

impl PenPoint {
    /// `mix(t, self, b)`.
    pub fn mix(&self, b: &PenPoint, t: f64) -> PenPoint {
        let l = |p: f64, q: f64| (1.0 - t) * p + t * q;
        let rotation = if self.rotation != b.rotation {
            let (a1, a2) = (self.rotation.to_radians(), b.rotation.to_radians());
            step_towards(a1, t * shortest_angle(a2, a1), a2).to_degrees()
        } else {
            self.rotation
        };
        PenPoint {
            x: l(self.x, b.x),
            y: l(self.y, b.y),
            pressure: l(self.pressure, b.pressure),
            x_tilt: l(self.x_tilt, b.x_tilt),
            y_tilt: l(self.y_tilt, b.y_tilt),
            rotation,
            tangential: l(self.tangential, b.tangential),
            time: l(self.time, b.time),
            speed: l(self.speed, b.speed),
            grow: l(self.grow, b.grow),
            fade: l(self.fade, b.fade),
        }
    }
}

/// Spacing until the next dab.
#[derive(Debug, Clone, Copy)]
pub struct Spacing {
    pub distance: bool,
    pub x: f64,
    pub y: f64,
    pub rotation: f64,
    pub flipped: bool,
    /// Airbrush interval in ms.
    pub interval: Option<f64>,
}

impl Default for Spacing {
    fn default() -> Self {
        Self { distance: true, x: 0.0, y: 0.0, rotation: 0.0, flipped: false, interval: None }
    }
}

/// Everything remembered between dabs.
#[derive(Debug, Clone, Default)]
pub struct DistanceInfo {
    accum: (f64, f64),
    accum_time: f64,
    pub spacing: Spacing,
    pub last_pos: (f64, f64),
    pub last_angle: f64,
    pub last_info: Option<PenPoint>,
    pub seq_no: i32,
    pub total: f64,
    pub max_pressure: f64,
    pub locked_angle: Option<f64>,
}

const MIN_SPACING: f64 = 0.5;

impl DistanceInfo {
    fn reset_accumulators(&mut self) {
        self.accum = (0.0, 0.0);
        self.accum_time = 0.0;
    }

    /// `getNextPointPosition`: fraction of the way to `end` where the next dab lands.
    pub fn next_point(&mut self, from: &PenPoint, end: &PenPoint) -> Option<f64> {
        let mut t = None;
        if self.spacing.distance {
            t = if self.spacing.x == self.spacing.y {
                self.next_isotropic(from, end)
            } else {
                self.next_elliptic(from, end)
            };
        }
        if let Some(interval) = self.spacing.interval {
            if from.time < end.time {
                let left = interval.clamp(0.5, 320_000.0) - self.accum_time;
                let dt = end.time - from.time;
                let timed = if left <= 0.0 {
                    self.reset_accumulators();
                    Some(0.0)
                } else if left <= dt {
                    self.reset_accumulators();
                    Some(left / dt)
                } else {
                    self.accum_time += dt;
                    None
                };
                t = match (t, timed) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (a, b) => a.or(b),
                };
            }
        }
        t
    }

    fn next_isotropic(&mut self, a: &PenPoint, b: &PenPoint) -> Option<f64> {
        if a.x == b.x && a.y == b.y {
            return None;
        }
        let spacing = self.spacing.x.max(MIN_SPACING);
        // Krita measures this one in single precision.
        let (dx, dy) = ((b.x - a.x) as f32, (b.y - a.y) as f32);
        let len = f64::from(((f64::from(dx) * f64::from(dx) + f64::from(dy) * f64::from(dy)).sqrt()) as f32);
        let left = spacing - self.accum.0;
        if left <= 0.0 {
            self.reset_accumulators();
            Some(0.0)
        } else if left <= len {
            self.reset_accumulators();
            Some(left / len)
        } else {
            self.accum.0 += len;
            None
        }
    }

    fn next_elliptic(&mut self, a: &PenPoint, b: &PenPoint) -> Option<f64> {
        if a.x == b.x && a.y == b.y {
            return None;
        }
        let ar = 1.0 / self.spacing.x.max(MIN_SPACING);
        let br = 1.0 / self.spacing.y.max(MIN_SPACING);
        let (x, y) = self.accum;
        let gamma = (x * ar).powi(2) + (y * br).powi(2) - 1.0;
        if gamma >= 0.0 {
            self.reset_accumulators();
            return Some(0.0);
        }
        let mut rot = self.spacing.rotation;
        if self.spacing.flipped {
            rot = 2.0 * PI - rot;
        }
        let (mut dx, mut dy) = (b.x - a.x, b.y - a.y);
        if rot > 2e-3 {
            let (s, c) = rot.sin_cos();
            (dx, dy) = (dx * c - dy * s, dx * s + dy * c);
        }
        let (dx, dy) = (dx.abs(), dy.abs());
        let alpha = (dx * ar).powi(2) + (dy * br).powi(2);
        let beta = x * dx * ar * ar + y * dy * br * br;
        let d4 = beta * beta - alpha * gamma;
        if d4 >= 0.0 {
            let k = (-beta + d4.sqrt()) / alpha;
            if (0.0..=1.0).contains(&k) {
                self.reset_accumulators();
                return Some(k);
            }
            self.accum.0 += dx;
            self.accum.1 += dy;
        }
        None
    }

    /// `registerPaintedDab`.
    pub fn register(&mut self, info: &DabInfo, spacing: Spacing) {
        self.total += (info.p.x - self.last_pos.0).hypot(info.p.y - self.last_pos.1);
        self.last_angle = info.drawing_angle(false);
        self.last_pos = (info.p.x, info.p.y);
        self.last_info = Some(info.p);
        self.spacing = spacing;
        self.seq_no += 1;
        self.max_pressure = self.max_pressure.max(info.p.pressure);
    }
}

/// `directionBetweenPoints`.
pub fn direction(from: (f64, f64), to: (f64, f64), default: f64) -> f64 {
    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
    if dx.abs() < 1e-12 && dy.abs() < 1e-12 { default } else { dy.atan2(dx) }
}

/// Small deterministic generator (the random sources of a stroke).
#[derive(Debug, Clone)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self(seed ^ 0x9E37_79B9_7F4A_7C15)
    }
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// 0..=1.
    pub fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1u64 << 53) - 1) as f64
    }
}

/// One dab as the options see it.
pub struct DabInfo<'a> {
    pub p: PenPoint,
    pub dist: &'a DistanceInfo,
    pub angle_override: Option<f64>,
    pub rng: &'a std::cell::RefCell<Rng>,
    /// Per-stroke random values by option.
    pub stroke_random: &'a std::cell::RefCell<HashMap<String, f64>>,
}

impl DabInfo<'_> {
    pub fn drawing_angle(&self, locked: bool) -> f64 {
        if let Some(a) = self.angle_override {
            return a;
        }
        if locked {
            if let Some(a) = self.dist.locked_angle {
                return a;
            }
        }
        direction(self.dist.last_pos, (self.p.x, self.p.y), self.dist.last_angle)
    }
    pub fn drawing_distance(&self) -> f64 {
        (self.p.x - self.dist.last_pos.0).hypot(self.p.y - self.dist.last_pos.1)
    }
    pub fn random(&self) -> f64 {
        self.rng.borrow_mut().unit()
    }
    pub fn stroke_value(&self, key: &str) -> f64 {
        if let Some(v) = self.stroke_random.borrow().get(key) {
            return *v;
        }
        let v = self.random();
        self.stroke_random.borrow_mut().insert(key.to_string(), v);
        v
    }
}

fn tilt_elevation(p: &PenPoint) -> f64 {
    let x = (p.x_tilt / 60.0).clamp(-1.0, 1.0);
    let y = (p.y_tilt / 60.0).clamp(-1.0, 1.0);
    let e = if x.abs() > y.abs() { (1.0 + y * y).sqrt() } else { (1.0 + x * x).sqrt() };
    let cos_alpha = (x * x + y * y).sqrt() / e;
    cos_alpha.min(1.0).acos() / (PI * 0.5)
}

fn tilt_direction(p: &PenPoint) -> f64 {
    let sign = |v: f64| if v >= 0.0 { 1.0 } else { -1.0 };
    let d = if p.x_tilt.abs() < 1e-12 && p.y_tilt.abs() < 1e-12 {
        -sign(p.x_tilt) * sign(p.y_tilt) * PI / 2.0
    } else {
        (-p.x_tilt).atan2(p.y_tilt)
    };
    d / (2.0 * PI) + 0.5
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Kind {
    Pressure,
    PressureIn,
    Tangential,
    DrawingAngle,
    XTilt,
    YTilt,
    TiltDirection,
    TiltElevation,
    Rotation,
    FuzzyDab,
    FuzzyStroke,
    Speed,
    Fade,
    Distance,
    Time,
    Perspective,
}

/// Krita evaluates the sensors in this order.
const ORDER: [(&str, Kind); 16] = [
    ("pressure", Kind::Pressure),
    ("pressurein", Kind::PressureIn),
    ("tangentialpressure", Kind::Tangential),
    ("drawingangle", Kind::DrawingAngle),
    ("xtilt", Kind::XTilt),
    ("ytilt", Kind::YTilt),
    ("ascension", Kind::TiltDirection),
    ("declination", Kind::TiltElevation),
    ("rotation", Kind::Rotation),
    ("fuzzy", Kind::FuzzyDab),
    ("fuzzystroke", Kind::FuzzyStroke),
    ("speed", Kind::Speed),
    ("fade", Kind::Fade),
    ("distance", Kind::Distance),
    ("time", Kind::Time),
    ("perspective", Kind::Perspective),
];

#[derive(Debug, Clone)]
struct Sensor {
    kind: Kind,
    table: Option<Vec<f64>>,
    length: f64,
    periodic: bool,
    offset: f64,
    locked: bool,
}

impl Sensor {
    fn additive(&self) -> bool {
        matches!(self.kind, Kind::FuzzyDab | Kind::FuzzyStroke | Kind::TiltDirection | Kind::Rotation)
    }
    fn absolute(&self) -> bool {
        self.kind == Kind::DrawingAngle
    }
    fn raw(&self, i: &DabInfo, id: &str) -> f64 {
        let ramp = |v: f64| {
            if self.periodic { (v % self.length) / self.length } else { v.min(self.length) / self.length }
        };
        match self.kind {
            Kind::Pressure => i.p.pressure,
            Kind::PressureIn => i.dist.max_pressure.max(i.p.pressure),
            Kind::Tangential => i.p.tangential,
            Kind::DrawingAngle => {
                let v = 0.5 + i.drawing_angle(self.locked) / (2.0 * PI) + self.offset / 360.0;
                if v > 1.0 { v - 1.0 } else { v }
            }
            Kind::XTilt => 1.0 - i.p.x_tilt.abs() / 60.0,
            Kind::YTilt => 1.0 - i.p.y_tilt.abs() / 60.0,
            Kind::TiltDirection => 2.0 * tilt_direction(&i.p) - 1.0,
            Kind::TiltElevation => tilt_elevation(&i.p),
            Kind::Rotation => i.p.rotation / 180.0,
            Kind::FuzzyDab => 2.0 * i.random() - 1.0,
            Kind::FuzzyStroke => 2.0 * i.stroke_value(id) - 1.0,
            Kind::Speed => i.p.speed,
            Kind::Fade => ramp(f64::from(i.dist.seq_no)),
            Kind::Distance => ramp(i.dist.total),
            Kind::Time => ramp(i.p.time),
            Kind::Perspective => 1.0,
        }
    }
    fn value(&self, i: &DabInfo, id: &str) -> f64 {
        let v = self.raw(i, id);
        let Some(table) = &self.table else { return v };
        if self.additive() {
            2.0 * lookup(0.5 * (v + 1.0), table) - 1.0
        } else if self.absolute() {
            (lookup((v + 0.5).rem_euclid(1.0), table) + 0.5).rem_euclid(1.0)
        } else {
            lookup(v, table)
        }
    }
}

/// `KisCurveOption`, compiled for one stroke.
#[derive(Debug, Clone)]
pub struct CurveOption {
    id: String,
    pub checked: bool,
    use_curve: bool,
    mode: u8,
    pub strength: f64,
    pub min: f64,
    pub max: f64,
    sensors: Vec<Sensor>,
    /// Rotation only: fan corners step in radians.
    pub fan_step: Option<f64>,
}

struct Parts {
    constant: f64,
    scaling: Option<f64>,
    additive: Option<f64>,
    absolute: Option<f64>,
}

impl CurveOption {
    pub fn off(id: &str) -> Self {
        Self {
            id: id.into(),
            checked: false,
            use_curve: false,
            mode: 0,
            strength: 1.0,
            min: 0.0,
            max: 1.0,
            sensors: Vec::new(),
            fan_step: None,
        }
    }

    pub fn new(id: &str, o: &KritaOption) -> Self {
        let common = o.common_curve.as_deref();
        let mut sensors = Vec::new();
        let mut fan_step = None;
        for (name, kind) in ORDER {
            let Some(s) = o.sensors.iter().find(|s| s.id == name) else { continue };
            sensors.push(compile(s, kind, common));
            if kind == Kind::DrawingAngle && s.fan_corners && !s.locked_angle && s.fan_corners_step > 0.0 {
                fan_step = Some(s.fan_corners_step.to_radians());
            }
        }
        Self {
            id: id.into(),
            checked: o.checked,
            use_curve: o.use_curve,
            mode: o.curve_mode,
            strength: o.value,
            min: o.min,
            max: o.max,
            sensors,
            fan_step,
        }
    }

    fn parts(&self, i: &DabInfo, use_strength: bool) -> Parts {
        let mut p = Parts {
            constant: if use_strength { self.strength } else { 1.0 },
            scaling: None,
            additive: None,
            absolute: None,
        };
        if !self.use_curve {
            return p;
        }
        let mut scale: Vec<f64> = Vec::new();
        for s in &self.sensors {
            let v = s.value(i, &self.id);
            if s.additive() {
                *p.additive.get_or_insert(0.0) += v;
            } else if s.absolute() {
                p.absolute = Some(v);
            } else {
                scale.push(v);
            }
        }
        if !scale.is_empty() {
            let max = scale.iter().copied().fold(f64::MIN, f64::max);
            let min = scale.iter().copied().fold(f64::MAX, f64::min);
            p.scaling = Some(if scale.len() == 1 {
                scale[0]
            } else {
                match self.mode {
                    1 => scale.iter().sum(),
                    2 => max,
                    3 => min,
                    4 => max - min,
                    _ => scale.iter().product(),
                }
            });
        }
        p
    }

    /// `computeSizeLikeValue`.
    pub fn size_like(&self, i: &DabInfo, use_strength: bool) -> f64 {
        let p = self.parts(i, use_strength);
        (p.constant
            * p.absolute.unwrap_or(1.0)
            * p.scaling.unwrap_or(1.0)
            * p.additive.map_or(1.0, |a| 0.5 * (a + 1.0)))
        .max(self.min)
        .min(self.max)
    }

    /// `size_like`, or 1 when the option is off.
    pub fn factor(&self, i: &DabInfo) -> f64 {
        if self.checked { self.size_like(i, true) } else { 1.0 }
    }

    /// `computeRotationLikeValue`, -1..=1.
    pub fn rotation_like(&self, i: &DabInfo, base: f64, scaling_coeff: f64) -> f64 {
        let p = self.parts(i, true);
        let offset = p.absolute.unwrap_or(base);
        let scaling = p.scaling.map_or(0.0, |s| 2.0 * s - 1.0);
        let v = 2.0 * offset + p.constant * (scaling_coeff * scaling + p.additive.unwrap_or(0.0));
        let w = wrap(v, -1.0, 1.0);
        if w.is_nan() { 0.0 } else { w }
    }

    pub fn is_random(&self) -> bool {
        self.sensors.iter().any(|s| matches!(s.kind, Kind::FuzzyDab | Kind::FuzzyStroke))
    }
}

/// `KisAlgebra2D::wrapValue`.
fn wrap(v: f64, lo: f64, hi: f64) -> f64 {
    let range = hi - lo;
    let mut r = (v - lo) % range;
    if r < 0.0 {
        r += range;
    }
    r + lo
}

fn compile(s: &KritaSensor, kind: Kind, common: Option<&str>) -> Sensor {
    let text = common.unwrap_or(&s.curve);
    let curve = if text.is_empty() { CubicCurve::identity() } else { CubicCurve::parse(text) };
    let default_len = if kind == Kind::Fade { 1000 } else { 30 };
    Sensor {
        kind,
        table: (!curve.is_identity()).then(|| curve.table(256)),
        length: f64::from(if s.length > 0 { s.length } else { default_len }),
        periodic: s.periodic,
        offset: s.angle_offset,
        locked: s.locked_angle,
    }
}
