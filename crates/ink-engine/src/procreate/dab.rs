//! Where the stamps of a stroke land and what each of them looks like.

use super::spec::{ProcreateBrushSpec, ProcreateResponse, Shifts};
use std::f32::consts::{PI, TAU};

/// Values read off Procreate's own brush previews (see `docs/brushes-procreate.md`).
#[derive(Debug, Clone)]
pub struct Tune {
    /// Visible tip against the size Procreate counts spacing and grain in.
    pub unit: f32,
    /// Added to every step between stamps, as a share of the tip.
    pub add_step: f32,
    pub lateral: f32,
    pub linear: f32,
    pub scatter: f32,
    pub taper_len: f32,
    pub taper_pow: f32,
    pub taper_tip: f32,
}

/// How much a stamp paints at a pressure, for brushes whose opacity or flow follow the pen.
const INK: [[f32; 2]; 11] = [
    [0.0, 0.0],
    [0.2, 0.15],
    [0.25, 0.2],
    [0.32, 0.27],
    [0.4, 0.37],
    [0.5, 0.49],
    [0.58, 0.65],
    [0.67, 0.79],
    [0.75, 0.94],
    [0.82, 1.0],
    [1.0, 1.0],
];

fn ink(pressure: f32) -> f32 {
    let i = INK.partition_point(|p| p[0] <= pressure).clamp(1, INK.len() - 1);
    let (a, b) = (INK[i - 1], INK[i]);
    a[1] + (b[1] - a[1]) * ((pressure - a[0]) / (b[0] - a[0])).clamp(0.0, 1.0)
}

impl Default for Tune {
    fn default() -> Self {
        Self {
            unit: std::f32::consts::SQRT_2,
            add_step: 0.01,
            lateral: 1.0,
            linear: 1.0,
            scatter: PI / 2.0,
            taper_len: 0.7,
            taper_pow: 0.55,
            taper_tip: 0.0,
        }
    }
}

/// Settings of the ordinary brush fields and the colors.
#[derive(Debug, Clone, Copy)]
pub struct Live {
    pub size: f32,
    pub flow: f32,
    /// Step as a share of the visible tip.
    pub spacing: f32,
    /// Radians.
    pub angle: f32,
    pub roundness: f32,
    pub fg: [f32; 3],
    pub bg: [f32; 3],
}

#[derive(Debug, Clone, Copy)]
pub struct Pen {
    pub x: f64,
    pub y: f64,
    pub pressure: f32,
    /// 1 upright, 0 flat.
    pub altitude: f32,
    /// Radians; `None` when the pen stands upright or there is none.
    pub azimuth: Option<f32>,
    pub roll: f32,
    /// 0 to 1.
    pub speed: f32,
    /// See `PenPoint`.
    pub grow: f32,
    pub fade: f32,
}

impl Pen {
    fn mix(&self, b: &Pen, t: f32) -> Pen {
        let l = |a: f32, b: f32| a + (b - a) * t;
        Pen {
            x: self.x + (b.x - self.x) * f64::from(t),
            y: self.y + (b.y - self.y) * f64::from(t),
            pressure: l(self.pressure, b.pressure),
            altitude: l(self.altitude, b.altitude),
            azimuth: if t < 0.5 { self.azimuth } else { b.azimuth },
            roll: if t < 0.5 { self.roll } else { b.roll },
            speed: l(self.speed, b.speed),
            grow: l(self.grow, b.grow),
            fade: l(self.fade, b.fade),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Dab {
    pub x: f32,
    pub y: f32,
    pub size: f32,
    pub cos: f32,
    pub sin: f32,
    /// Squash along and across the tip; negative when mirrored.
    pub rx: f32,
    pub ry: f32,
    pub flow: f32,
    /// Light Glaze: share of the way to its own strength a stamp takes the canvas.
    pub glaze: f32,
    /// Equal stamps on one spot.
    pub times: f32,
    /// Alpha the stamp may build up to.
    pub cap: f32,
    pub depth: f32,
    /// Grain pixels are at `(offset + position)` in canvas pixels, turned by `grain_turn`.
    pub grain_offset: [f32; 2],
    pub grain_turn: f32,
    pub grain_zoom: f32,
    /// Share of the paint that spreads out of the tip's gray parts.
    pub bleed: f32,
    pub color: [f32; 3],
    pub wetness: f32,
    pub blur: f32,
    /// Fade across the tip of a leaning pencil.
    pub shade: [f32; 2],
    /// Way from the start of the stroke.
    pub way: f32,
}

#[derive(Debug, Clone)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Self(seed ^ 0x9E37_79B9_7F4A_7C15)
    }
    pub fn unit(&mut self) -> f32 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        ((z ^ (z >> 31)) >> 40) as f32 / (1u64 << 24) as f32
    }
    pub fn signed(&mut self) -> f32 {
        self.unit() * 2.0 - 1.0
    }
}

/// Smooth curve through sorted points, never leaving their range.
pub fn curve(points: &[[f32; 2]], x: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    let n = points.len();
    if n < 2 || (n == 2 && points[0] == [0.0; 2] && points[1] == [1.0; 2]) {
        return x;
    }
    let i = points.partition_point(|p| p[0] <= x).clamp(1, n - 1);
    let (a, b) = (points[i - 1], points[i]);
    let slope = |i: usize, j: usize| (points[j][1] - points[i][1]) / (points[j][0] - points[i][0]).max(1e-4);
    let tangent = |k: usize| {
        if k == 0 {
            slope(0, 1)
        } else if k == n - 1 {
            slope(n - 2, n - 1)
        } else {
            let (l, r) = (slope(k - 1, k), slope(k, k + 1));
            if l * r <= 0.0 { 0.0 } else { 2.0 * l * r / (l + r) }
        }
    };
    let h = (b[0] - a[0]).max(1e-4);
    let t = ((x - a[0]) / h).clamp(0.0, 1.0);
    let (t2, t3) = (t * t, t * t * t);
    let y = (2.0 * t3 - 3.0 * t2 + 1.0) * a[1]
        + (t3 - 2.0 * t2 + t) * h * tangent(i - 1)
        + (3.0 * t2 - 2.0 * t3) * b[1]
        + (t3 - t2) * h * tangent(i);
    y.clamp(0.0, 1.0)
}

/// `amount` 1 follows the value, -1 turns it around, 0 ignores it.
fn respond(amount: f32, v: f32) -> f32 {
    if amount >= 0.0 { 1.0 - amount * (1.0 - v) } else { 1.0 + amount * v }
}

fn response(r: &ProcreateResponse, pressure: f32) -> f32 {
    respond(r.amount, curve(&r.curve, pressure))
}

pub fn rgb_to_hsl([r, g, b]: [f32; 3]) -> [f32; 3] {
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let (l, d) = ((max + min) / 2.0, max - min);
    if d < 1e-6 {
        return [0.0, 0.0, l];
    }
    let s = d / (1.0 - (2.0 * l - 1.0).abs()).max(1e-6);
    let h = if max == r {
        ((g - b) / d).rem_euclid(6.0)
    } else if max == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    [h / 6.0, s, l]
}

pub fn hsl_to_rgb([h, s, l]: [f32; 3]) -> [f32; 3] {
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let f = |n: f32| {
        let k = (n + h * 6.0).rem_euclid(6.0);
        l + c * ((2.0 - (k - 3.0).abs()).clamp(0.0, 1.0) - 0.5)
    };
    // Offsets that put red, green and blue at their peaks.
    [f(3.0), f(1.0), f(5.0)].map(|v| v.clamp(0.0, 1.0))
}

/// Moves `color` by random shifts of the given strength.
fn shift(color: [f32; 3], s: &Shifts, bg: [f32; 3], rng: &mut Rng) -> [f32; 3] {
    if s.iter().all(|v| *v == 0.0) {
        return color;
    }
    let mut c = color;
    if s[4] > 0.0 {
        let k = s[4] * rng.unit();
        c = std::array::from_fn(|i| c[i] + (bg[i] - c[i]) * k);
    }
    let [mut h, mut sat, mut l] = rgb_to_hsl(c);
    h += s[0] * rng.signed() * 0.5;
    sat = (sat + s[1] * rng.signed()).clamp(0.0, 1.0);
    l += (1.0 - l) * s[2] * rng.unit();
    l -= l * s[3] * rng.unit();
    hsl_to_rgb([h.rem_euclid(1.0), sat, l.clamp(0.0, 1.0)])
}

/// Color moved by the pen: `v` is 0 to 1.
fn pen_color(c: [f32; 3], s: &[f32; 4], bg: [f32; 3], v: f32) -> [f32; 3] {
    if s.iter().all(|k| *k == 0.0) {
        return c;
    }
    let side = |k: f32| if k >= 0.0 { k * v } else { -k * (1.0 - v) };
    let k = side(s[3]);
    let c: [f32; 3] = std::array::from_fn(|i| c[i] + (bg[i] - c[i]) * k);
    let [h, sat, l] = rgb_to_hsl(c);
    hsl_to_rgb([
        (h + s[0] * v).rem_euclid(1.0),
        (sat * respond(s[1], v)).clamp(0.0, 1.0),
        (l * respond(s[2], v)).clamp(0.0, 1.0),
    ])
}

/// Walks along the pen's path and sets stamps.
pub struct Planner {
    spec: ProcreateBrushSpec,
    live: Live,
    tune: Tune,
    rng: Rng,
    last: Option<Pen>,
    /// Way left to the next stamp.
    next: f32,
    travelled: f32,
    /// Whole length of the stroke once it is known.
    pub length: Option<f32>,
    stroke_color: [f32; 3],
    stroke_turn: f32,
    stroke_offset: [f32; 2],
    /// Where the pen was at the stamp before.
    prev: Option<(f64, f64)>,
    pub made: u64,
}

impl Planner {
    pub fn new(spec: &ProcreateBrushSpec, live: Live, tune: Tune, seed: u64) -> Self {
        let mut rng = Rng::new(seed);
        let stroke_color = shift(live.fg, &spec.color.stroke, live.bg, &mut rng);
        let stroke_turn = if spec.shape.randomised { rng.unit() * TAU } else { 0.0 };
        let stroke_offset = match &spec.grain {
            Some(g) if g.offset_jitter && !g.texturized => [rng.unit() * 4096.0, rng.unit() * 4096.0],
            _ => [0.0; 2],
        };
        Self {
            spec: spec.clone(),
            live,
            tune,
            rng,
            last: None,
            next: 0.0,
            travelled: 0.0,
            length: None,
            stroke_color,
            stroke_turn,
            stroke_offset,
            prev: None,
            made: 0,
        }
    }

    /// Size and opacity factors of the taper at this point of the stroke.
    fn taper(&self) -> (f32, f32) {
        let t = &self.spec.taper;
        let edge = |way: f32, len: f32| {
            let len = len * self.tune.taper_len;
            if len <= 0.0 { 1.0 } else { (way / len).clamp(0.0, 1.0) }
        };
        // Without the whole length only the start can narrow, as if the stroke were an average one.
        let whole = self.length.unwrap_or(self.live.size * 8.0).max(1.0);
        let mut k = edge(self.travelled / whole, t.start);
        if let Some(l) = self.length {
            k = k.min(edge((l - self.travelled) / l.max(1.0), t.end));
        }
        let k = k.powf((self.tune.taper_pow * (1.0 - self.tune.taper_tip * t.tip)).max(0.05));
        (1.0 - t.size * (1.0 - k), 1.0 - t.opacity * (1.0 - k))
    }

    fn pressure(&self, p: &Pen) -> f32 {
        curve(&self.spec.pressure_curve, p.pressure)
    }

    /// 0 while the pen stands steeper than the tilt setting, 1 when it lies.
    fn lean(&self, p: &Pen) -> f32 {
        let from = self.spec.tilt_angle.clamp(0.0, 1.0);
        if from <= 0.0 || p.altitude >= from { 0.0 } else { ((from - p.altitude) / from).clamp(0.0, 1.0) }
    }

    fn size_at(&self, p: &Pen) -> f32 {
        let s = &self.spec;
        let press = response(&s.pressure_size, self.pressure(p));
        let speed = respond(-s.speed_size, p.speed).min(1.0);
        let tilt = 1.0 + s.tilt_size * self.lean(p) * 3.0;
        self.live.size * press * speed * tilt * self.taper().0 * (1.0 + p.grow)
    }

    fn step(&self, size: f32, p: &Pen) -> f32 {
        let fast = 1.0 + self.spec.speed_spacing * p.speed;
        (size * (self.live.spacing * fast + self.tune.add_step)).max(0.35)
    }

    /// Moves the pen to `to`, adding stamps on the way.
    pub fn move_to(&mut self, to: &Pen, out: &mut Vec<Dab>) {
        let Some(from) = self.last.replace(*to) else { return };
        let (dx, dy) = ((to.x - from.x) as f32, (to.y - from.y) as f32);
        let len = dx.hypot(dy);
        if len <= 0.0 {
            return;
        }
        let mut at = 0.0;
        while at + self.next <= len {
            at += self.next;
            self.travelled += self.next;
            let pen = from.mix(to, at / len);
            // Procreate turns a stamp along the line from the stamp before it.
            let dir = match self.prev.replace((pen.x, pen.y)) {
                None => dy.atan2(dx),
                Some((x, y)) => ((pen.y - y) as f32).atan2((pen.x - x) as f32),
            };
            self.stamp(&pen, dir, out);
            let wide = 1.0 + self.spec.spacing_jitter * self.rng.unit();
            self.next = self.step(self.size_at(&pen), &pen) * wide;
        }
        self.next -= len - at;
        self.travelled += len - at;
    }

    /// Pen up: a tap that never moved still leaves a stamp.
    pub fn finish(&mut self, out: &mut Vec<Dab>) {
        if let Some(p) = self.last.filter(|_| self.made == 0) {
            self.stamp(&p, 0.0, out);
        }
    }

    fn stamp(&mut self, p: &Pen, dir: f32, out: &mut Vec<Dab>) {
        self.made += 1;
        let pressure = self.pressure(p);
        let lean = self.lean(p);
        let size = self.size_at(p);
        let (_, taper_opacity) = self.taper();
        let s = &self.spec;
        let rng = &mut self.rng;
        let shape = &s.shape;
        let most = shape.count.clamp(1, 16);
        let count = if shape.count_jitter > 0.0 {
            let least = 1.0 + (most as f32 - 1.0) * (1.0 - shape.count_jitter);
            (least + (most as f32 - least) * rng.unit()).round() as u32
        } else {
            most
        };
        let fade = if s.fall_off > 0.0 {
            // Full fall off is gone after one tip, a small one after many.
            let reach = self.live.size * (1.0 / s.fall_off.max(0.001)).powi(2);
            (1.0 - self.travelled / reach).max(0.0)
        } else {
            1.0
        };
        // Pressure thins every stamp, not the stroke as a whole.
        let thin = |r: &ProcreateResponse| respond(r.amount, ink(curve(&r.curve, pressure)));
        let paint = thin(&s.pressure_opacity)
            * thin(&s.pressure_flow)
            * taper_opacity
            * respond(-s.speed_opacity, p.speed).min(1.0)
            * (1.0 - s.tilt_opacity * lean)
            * (1.0 - p.fade)
            * fade;
        let flow = if s.rendering == "lightGlaze" { paint } else { self.live.flow * paint };
        let bleed = curve(&s.pressure_bleed.curve, pressure) * s.pressure_bleed.amount;
        let bleed = (bleed + s.tilt_bleed * lean).clamp(0.0, 1.0);
        let mut base = pen_color(self.stroke_color, &s.color.pressure, self.live.bg, pressure);
        base = pen_color(base, &s.color.tilt, self.live.bg, lean);
        base = pen_color(base, &s.color.roll, self.live.bg, p.roll.rem_euclid(TAU) / TAU);
        let shade = match p.azimuth {
            Some(a) if s.tilt_gradation * lean > 0.0 => [a.cos(), a.sin()].map(|v| v * s.tilt_gradation * lean),
            _ => [0.0; 2],
        };
        // Stamps that would all look the same are painted as one.
        let varied = shape.scatter > 0.0
            || shape.flip_x
            || shape.flip_y
            || shape.roundness_jitter + shape.roundness_jitter_x > 0.0
            || s.jitter_size + s.jitter_opacity + s.jitter_lateral + s.jitter_linear > 0.0
            || s.color.stamp.iter().any(|v| *v != 0.0);
        let (stamps, times) = if varied { (count.max(1), 1) } else { (1, count.max(1)) };
        for _ in 0..stamps {
            let size = size * (1.0 - s.jitter_size * rng.unit());
            let mut turn = self.live.angle + self.stroke_turn;
            match (shape.azimuth, p.azimuth) {
                (true, Some(a)) => {
                    turn += a;
                    if shape.roll {
                        turn += p.roll;
                    }
                }
                _ => turn += shape.rotation * dir,
            }
            if shape.scatter > 0.0 {
                turn += rng.signed() * shape.scatter * self.tune.scatter;
            }
            let round = |r: &[f32; 2], v: f32| r[0] + (r[1] - r[0]) * v;
            let mut ry = self.live.roundness * round(&shape.pressure_roundness, pressure) * round(&shape.tilt_roundness, lean);
            let mut rx = 1.0;
            ry *= 1.0 - shape.roundness_jitter * rng.unit();
            rx *= 1.0 - shape.roundness_jitter_x * rng.unit();
            if shape.flip_x && rng.unit() < 0.5 {
                rx = -rx;
            }
            if shape.flip_y && rng.unit() < 0.5 {
                ry = -ry;
            }
            let side = rng.signed() * s.jitter_lateral * self.tune.lateral * size;
            let along = rng.signed() * s.jitter_linear * self.tune.linear * size;
            let (dc, ds) = (dir.cos(), dir.sin());
            let x = p.x as f32 - ds * side + dc * along;
            let y = p.y as f32 + dc * side + ds * along;
            let (depth, offset, grain_turn, zoom) = match &s.grain {
                Some(g) => {
                    let depth = g.depth - (g.depth - g.depth_minimum).max(0.0) * g.depth_jitter * rng.unit();
                    let k = if g.texturized { 1.0 } else { g.movement };
                    // Movement 0 keeps the grain on the tip, 1 on the canvas.
                    let hold = [self.stroke_offset[0] - x * (1.0 - k), self.stroke_offset[1] - y * (1.0 - k)];
                    let turn = if g.texturized { 0.0 } else { g.rotation * dir };
                    let follow = size / self.live.size.max(0.01);
                    let zoom = if g.texturized { 1.0 } else { g.zoom + (1.0 - g.zoom) * follow };
                    (depth, hold, turn, zoom)
                }
                None => (0.0, [0.0; 2], 0.0, 1.0),
            };
            let wet = (s.wet.dilution * (1.0 - s.wet.wetness_jitter * rng.unit())).clamp(0.0, 1.0);
            out.push(Dab {
                x,
                y,
                size: size.max(0.3),
                cos: turn.cos(),
                sin: turn.sin(),
                rx: if rx.abs() < 0.01 { 0.01 } else { rx },
                ry: if ry.abs() < 0.01 { 0.01 } else { ry },
                flow: flow * (1.0 - s.jitter_opacity * rng.unit()),
                glaze: self.live.flow,
                times: times as f32,
                cap: 1.0,
                depth: depth.clamp(0.0, 1.0),
                grain_offset: offset,
                grain_turn,
                grain_zoom: zoom.max(0.01),
                bleed,
                color: shift(base, &s.color.stamp, self.live.bg, rng),
                wetness: wet,
                shade,
                way: self.travelled,
                blur: s.wet.blur * (1.0 - s.wet.blur_jitter * rng.unit()),
            });
        }
    }
}
