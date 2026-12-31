//! The brush of libmypaint (`mypaint-brush.c`): turns pen movement into dabs.

use super::color::{hsl_to_rgb, hsv_to_rgb, mix, rgb_to_hsl, rgb_to_hsv};
use super::spec::{Mapping, COUNT, INPUTS, S};
use super::surface::{Dab, Surface};
use crate::krita::smudge::LayerReader;
use crate::stroke::rulers::SymmetryBranch;

const RADIUS_MIN: f32 = 0.2;
const RADIUS_MAX: f32 = 1000.0;
const GRID: f32 = 256.0;

/// Pen position with everything MyPaint asks for.
#[derive(Clone, Copy, Debug, Default)]
pub struct Event {
    pub x: f32,
    pub y: f32,
    pub pressure: f32,
    /// -1 to 1
    pub tilt: (f32, f32),
    /// Turns
    pub barrel: f32,
    /// Thickness and opacity factors of an edited vector line.
    pub edited: (f32, f32),
}

struct Random(u64);

impl Random {
    fn next(&mut self) -> f32 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        ((z ^ (z >> 31)) >> 40) as f32 / (1u64 << 24) as f32
    }

    fn gauss(&mut self) -> f32 {
        (0..4).map(|_| self.next()).sum::<f32>() * 1.732_050_8 - 3.464_101_6
    }
}

/// Paint picked up from the canvas: the mix, the last color taken, and how fresh that one is.
#[derive(Clone, Copy, Default)]
struct Bucket {
    held: [f32; 4],
    last: [f32; 4],
    fresh: f32,
}

#[derive(Clone, Copy, Default)]
struct State {
    x: f32,
    y: f32,
    pressure: f32,
    partial_dabs: f32,
    radius: f32,
    actual: (f32, f32),
    slow_move: (f32, f32),
    slow_speed: [f32; 2],
    stroke: f32,
    started: bool,
    custom: f32,
    ratio: f32,
    angle: f32,
    /// Direction without and with its sense
    line: (f32, f32),
    way: (f32, f32),
    declination: f32,
    ascension: f32,
    declination_xy: (f32, f32),
    flip: f32,
    grid: (f32, f32),
    edited: (f32, f32),
    dabs: [f32; 3],
    barrel: f32,
}

/// A part of the way to the next pen point.
#[derive(Clone, Copy)]
struct Target {
    x: f32,
    y: f32,
    pressure: f32,
    declination: f32,
    ascension: f32,
    declination_xy: (f32, f32),
    barrel: f32,
}

pub struct Brush {
    map: Vec<Mapping>,
    value: [f32; COUNT],
    state: State,
    buckets: Vec<Bucket>,
    speed: [(f32, f32, f32); 2],
    random: Random,
    random_input: f32,
    skip: f32,
    skip_last: (f32, f32),
    skipped_time: f64,
    is_new: bool,
    color: [f32; 3],
    linear: bool,
}

fn decay(time: f32, t: f32) -> f32 {
    if time <= 0.001 { 0.0 } else { (-t / time).exp() }
}

fn turn(from: f32, to: f32) -> f32 {
    (to - from + 180.0).rem_euclid(360.0) - 180.0
}

impl Brush {
    /// `color` is the straight sRGB drawing color.
    pub fn new(map: Vec<Mapping>, color: [f32; 3], linear: bool, seed: u64) -> Self {
        let speed = [S::SPEED1_GAMMA, S::SPEED2_GAMMA].map(|s| {
            let gamma = map[s as usize].base.exp();
            let m = 0.015 * (45.0 + gamma);
            (gamma, m, 0.5 - m * (45.0 + gamma).ln())
        });
        let color = if linear { color.map(|v| v.powf(2.2)) } else { color };
        let buckets = if map[S::SMUDGE_BUCKET as usize].is_constant() { 1 } else { 256 };
        Self {
            value: [0.0; COUNT],
            state: State::default(),
            buckets: vec![Bucket::default(); buckets],
            speed,
            random: Random(seed),
            random_input: 0.0,
            skip: 0.0,
            skip_last: (0.0, 0.0),
            skipped_time: 0.0,
            is_new: true,
            color,
            linear,
            map,
        }
    }

    fn v(&self, s: S) -> f32 {
        self.value[s as usize]
    }

    fn base(&self, s: S) -> f32 {
        self.map[s as usize].base
    }

    pub fn sprays(&self) -> bool {
        let m = &self.map[S::DABS_PER_SECOND as usize];
        m.base > 0.0 || !m.is_constant()
    }

    fn step(&mut self, ddab: f32, d: Target, dt: f32) {
        let dt = if dt <= 0.0 { 0.001 } else { dt };
        let base_radius = self.base(S::RADIUS).exp();
        let threshold = self.base(S::STROKE_THRESHOLD);
        let grid = GRID * self.v(S::GRIDMAP_SCALE).exp();
        let grid_scale = (self.v(S::GRIDMAP_SCALE_X), self.v(S::GRIDMAP_SCALE_Y));
        let s = &mut self.state;
        s.x += d.x;
        s.y += d.y;
        s.pressure = (s.pressure + d.pressure).max(0.0);
        s.declination += d.declination;
        s.ascension += d.ascension;
        s.declination_xy.0 += d.declination_xy.0;
        s.declination_xy.1 += d.declination_xy.1;
        s.barrel += d.barrel;
        let cell = |v: f32, scale: f32| {
            let g = (v * scale).abs().rem_euclid(grid) / grid * GRID;
            if v < 0.0 { GRID - g } else { g }
        };
        s.grid = (cell(s.actual.0, grid_scale.0), cell(s.actual.1, grid_scale.1));
        if !s.started && s.pressure > threshold + 0.0001 {
            s.started = true;
            s.stroke = 0.0;
        } else if s.started && s.pressure <= threshold * 0.9 + 0.0001 {
            s.started = false;
        }

        let (vx, vy) = (d.x / dt, d.y / dt);
        let speed = vx.hypot(vy);
        let way = s.way.1.atan2(s.way.0).to_degrees();
        let log_speed = |i: usize| (self.speed[i].0 + s.slow_speed[i]).ln() * self.speed[i].1 + self.speed[i].2;
        let radius_log = self.map[S::RADIUS as usize].base;
        let inputs: [f32; INPUTS.len()] = [
            s.pressure * self.map[S::PRESSURE_GAIN as usize].base.exp(),
            self.random_input,
            s.stroke.min(1.0),
            (s.line.1.atan2(s.line.0).to_degrees() + 180.0).rem_euclid(180.0),
            s.declination,
            (s.ascension + 180.0).rem_euclid(360.0) - 180.0,
            log_speed(0),
            log_speed(1),
            s.custom,
            (way + 360.0) % 360.0,
            turn(s.ascension, (way + 90.0).rem_euclid(360.0)),
            s.declination_xy.0,
            s.declination_xy.1,
            s.grid.0.clamp(0.0, GRID),
            s.grid.1.clamp(0.0, GRID),
            0.0,
            radius_log,
            s.barrel.rem_euclid(360.0),
        ];
        for (v, m) in self.value.iter_mut().zip(&self.map) {
            *v = m.at(&inputs);
        }

        let value = &self.value;
        let v = |k: S| value[k as usize];
        let s = &mut self.state;
        s.dabs = [v(S::DABS_PER_BASIC_RADIUS), v(S::DABS_PER_ACTUAL_RADIUS), v(S::DABS_PER_SECOND)];
        let k = 1.0 - decay(v(S::SLOW_TRACKING_PER_DAB), ddab);
        s.actual.0 += (s.x - s.actual.0) * k;
        s.actual.1 += (s.y - s.actual.1) * k;
        for (i, slow) in [S::SPEED1_SLOWNESS, S::SPEED2_SLOWNESS].into_iter().enumerate() {
            s.slow_speed[i] += (speed - s.slow_speed[i]) * (1.0 - decay(v(slow), dt));
        }
        let k = 1.0 - decay(((v(S::OFFSET_BY_SPEED_SLOWNESS) * 0.01).exp() - 1.0).max(0.002), dt);
        s.slow_move.0 += (vx - s.slow_move.0) * k;
        s.slow_move.1 += (vy - s.slow_move.1) * k;
        let k = 1.0 - decay((v(S::DIRECTION_FILTER) * 0.5).exp() - 1.0, d.x.hypot(d.y));
        s.way.0 += (d.x - s.way.0) * k;
        s.way.1 += (d.y - s.way.1) * k;
        // Turning back does not count: the closer of both senses is taken.
        let sense = if s.line.0 * d.x + s.line.1 * d.y < 0.0 { -1.0 } else { 1.0 };
        s.line.0 += (d.x * sense - s.line.0) * k;
        s.line.1 += (d.y * sense - s.line.1) * k;
        s.custom += (v(S::CUSTOM_INPUT) - s.custom) * (1.0 - decay(v(S::CUSTOM_INPUT_SLOWNESS), 0.1));

        let stroke = (s.stroke + d.x.hypot(d.y) / base_radius * (-v(S::STROKE_DURATION)).exp()).max(0.0);
        let wrap = 1.0 + v(S::STROKE_HOLDTIME).max(0.0);
        s.stroke = if stroke < wrap {
            stroke
        } else if wrap > 10.9 {
            1.0
        } else {
            stroke % wrap
        };
        s.radius = (v(S::RADIUS).exp() * s.edited.0).clamp(RADIUS_MIN, RADIUS_MAX);
        s.ratio = v(S::ELLIPTICAL_DAB_RATIO);
        s.angle = (v(S::ELLIPTICAL_DAB_ANGLE) + 180.0).rem_euclid(180.0) - 180.0;
    }

    fn offset(&self, base_radius: f32) -> (f32, f32) {
        let times = self.v(S::OFFSET_MULTIPLIER).exp();
        if !times.is_finite() {
            return (0.0, 0.0);
        }
        let s = &self.state;
        let way = (s.way.1.atan2(s.way.0).to_degrees() - 90.0) % 360.0;
        let adjust = self.v(S::OFFSET_ANGLE_ADJ);
        let (mut dx, mut dy) = (self.v(S::OFFSET_X), self.v(S::OFFSET_Y));
        let mut add = |angle: f32, by: f32| {
            let (sn, cs) = angle.to_radians().sin_cos();
            dx += cs * by;
            dy += sn * by;
        };
        add(way + adjust, self.v(S::OFFSET_ANGLE));
        add(s.ascension + adjust, self.v(S::OFFSET_ANGLE_ASC));
        add(-adjust, self.v(S::OFFSET_ANGLE_VIEW));
        add(way + adjust * s.flip, self.v(S::OFFSET_ANGLE_2).max(0.0) * s.flip);
        add(s.ascension + adjust * s.flip, self.v(S::OFFSET_ANGLE_2_ASC).max(0.0) * s.flip);
        add(-adjust, self.v(S::OFFSET_ANGLE_2_VIEW).max(0.0) * s.flip);
        let k = base_radius * times;
        ((dx * k).clamp(-3240.0, 3240.0), (dy * k).clamp(-3240.0, 3240.0))
    }

    fn bucket(&self) -> usize {
        (self.v(S::SMUDGE_BUCKET).round().max(0.0) as usize).min(self.buckets.len() - 1)
    }

    /// Picks up paint. `false` when this dab must not be drawn.
    fn pick_up(&mut self, x: f32, y: f32, radius: f32, plain: bool, surface: &mut Surface, layer: LayerReader) -> bool {
        let paint = self.v(S::PAINT_MODE);
        let mut keep = self.v(S::SMUDGE_LENGTH).max(0.01);
        let i = self.bucket();
        let mut b = self.buckets[i];
        b.fresh *= keep;
        if b.fresh < ((0.5 * keep).powf(self.v(S::SMUDGE_LENGTH_LOG)) + 1e-16).min(1.0) {
            if b.fresh == 0.0 {
                keep = 0.0;
            }
            b.fresh = 1.0;
            let r = (radius * self.v(S::SMUDGE_RADIUS_LOG).exp()).clamp(RADIUS_MIN, RADIUS_MAX);
            let random = &mut self.random;
            let c = surface.color_at(x, y, r, if plain { -1.0 } else { paint }, &mut || random.next(), layer);
            let limit = self.v(S::SMUDGE_TRANSPARENCY);
            if (limit > 0.0 && c[3] < limit) || (limit < 0.0 && c[3] > -limit) {
                self.buckets[i] = b;
                return false;
            }
            b.last = c;
        }
        let c = b.last;
        if plain {
            let new = (1.0 - keep) * c[3];
            for k in 0..3 {
                b.held[k] = keep * b.held[k] + new * c[k];
            }
            b.held[3] = (keep * b.held[3] + new).clamp(0.0, 1.0);
        } else if c[3] > 0.01 {
            b.held = mix(b.held, c, keep, paint);
        } else {
            b.held[3] = (b.held[3] + c[3]) / 2.0;
        }
        self.buckets[i] = b;
        true
    }

    fn draw(&mut self, surface: &mut Surface, branches: &[SymmetryBranch], layer: LayerReader) {
        let mut opaque =
            (self.v(S::OPAQUE).max(0.0) * self.v(S::OPAQUE_MULTIPLY) * self.state.edited.1).clamp(0.0, 1.0);
        let linearize = self.base(S::OPAQUE_LINEARIZE);
        if linearize != 0.0 {
            let per_pixel = ((self.state.dabs[0] + self.state.dabs[1]) * 2.0).max(1.0);
            opaque = 1.0 - (1.0 - opaque).powf(1.0 / (1.0 + linearize * (per_pixel - 1.0)));
        }
        let base_radius = self.base(S::RADIUS).exp();
        let (dx, dy) = self.offset(base_radius);
        let speed = self.v(S::OFFSET_BY_SPEED) * 0.1;
        let mut x = self.state.actual.0 + dx + self.state.slow_move.0 * speed;
        let mut y = self.state.actual.1 + dy + self.state.slow_move.1 * speed;
        let scatter = self.v(S::OFFSET_BY_RANDOM);
        if scatter != 0.0 {
            let by = scatter.max(0.0) * base_radius;
            x += self.random.gauss() * by;
            y += self.random.gauss() * by;
        }
        let mut radius = self.state.radius;
        let by_random = self.v(S::RADIUS_BY_RANDOM);
        if by_random != 0.0 {
            radius = ((self.v(S::RADIUS) + self.random.gauss() * by_random).exp() * self.state.edited.0)
                .clamp(RADIUS_MIN, RADIUS_MAX);
            opaque *= (self.state.radius / radius).powi(2).min(1.0);
        }

        let paint = self.v(S::PAINT_MODE);
        let plain = paint <= 0.0 && self.map[S::PAINT_MODE as usize].is_constant();
        let smudge = self.v(S::SMUDGE);
        let smudges = smudge != 0.0 || !self.map[S::SMUDGE as usize].is_constant();
        if self.v(S::SMUDGE_LENGTH) < 1.0
            && smudges
            && !self.pick_up(x.round(), y.round(), radius, plain, surface, layer)
        {
            return;
        }
        let mut color = self.color;
        let mut alpha = 1.0;
        if smudge > 0.0 {
            let t = smudge.min(1.0);
            let held = self.buckets[self.bucket()].held;
            alpha = ((1.0 - t) + t * held[3]).clamp(0.0, 1.0);
            if alpha > 0.0 {
                color = if plain {
                    [0, 1, 2].map(|i| (t * held[i] + (1.0 - t) * color[i]) / alpha)
                } else {
                    let c = mix(held, [color[0], color[1], color[2], 1.0], t, paint);
                    [c[0], c[1], c[2]]
                };
            }
        }
        alpha *= 1.0 - self.v(S::ERASER);

        let hsv = [S::CHANGE_COLOR_H, S::CHANGE_COLOR_HSV_S, S::CHANGE_COLOR_V].map(|s| self.v(s));
        let hsl = [S::CHANGE_COLOR_L, S::CHANGE_COLOR_HSL_S].map(|s| self.v(s));
        let (by_hsv, by_hsl) = (hsv.iter().any(|v| *v != 0.0), hsl.iter().any(|v| *v != 0.0));
        let curve = |c: [f32; 3], e: f32| if self.linear && (by_hsv || by_hsl) { c.map(|v| v.max(0.0).powf(e)) } else { c };
        color = curve(color, 1.0 / 2.2);
        if by_hsv {
            let [h, s, v] = rgb_to_hsv(color);
            color = hsv_to_rgb([h + hsv[0], s + s * v * hsv[1], v + hsv[2]]);
        }
        if by_hsl {
            let [h, s, l] = rgb_to_hsl(color);
            let l = l + hsl[0];
            color = hsl_to_rgb([h, s + s * (1.0 - l).abs().min(l.abs()) * 2.0 * hsl[1], l]);
        }
        color = curve(color, 2.2);

        let mut hardness = self.v(S::HARDNESS).clamp(0.0, 1.0);
        let fade = self.v(S::ANTI_ALIASING);
        if radius * (1.0 - hardness) < fade {
            // Softer, but as wide to the eye as before.
            let optical = radius - (1.0 - hardness) * radius / 2.0;
            hardness = (optical - fade / 2.0) / (optical + fade / 2.0);
            radius = fade / (1.0 - hardness);
        }
        let snap = self.v(S::SNAP_TO_PIXEL);
        if snap > 0.0 {
            x += (x.floor() + 0.5 - x) * snap;
            y += (y.floor() + 0.5 - y) * snap;
            let whole = ((radius * 2.0).round() / 2.0).max(0.5) - if snap > 0.9999 { 0.0001 } else { 0.0 };
            radius += (whole - radius) * snap;
        }
        let dab = Dab {
            x,
            y,
            radius,
            color,
            alpha,
            opaque,
            hardness,
            softness: self.v(S::SOFTNESS),
            ratio: self.state.ratio,
            angle: self.state.angle,
            lock_alpha: self.v(S::LOCK_ALPHA),
            colorize: self.v(S::COLORIZE),
            posterize: self.v(S::POSTERIZE),
            posterize_num: self.v(S::POSTERIZE_NUM),
            paint,
        };
        surface.draw(dab, layer);
        for b in branches {
            let (x, y) = b.transform_point(f64::from(x), f64::from(y));
            let (sn, cs) = f64::from(dab.angle).to_radians().sin_cos();
            let (vx, vy) = b.transform_vec(cs, sn);
            let angle = vy.atan2(vx).to_degrees() as f32;
            surface.draw(Dab { x: x as f32, y: y as f32, angle, ..dab }, layer);
        }
    }

    fn dabs_to(&mut self, x: f32, y: f32, dt: f32) -> f32 {
        let base = self.base(S::RADIUS).exp().clamp(RADIUS_MIN, RADIUS_MAX);
        let s = &mut self.state;
        if s.radius == 0.0 {
            s.radius = base;
        }
        let (dx, dy) = (x - s.x, y - s.y);
        let dist = if s.ratio > 1.0 {
            let (sn, cs) = s.angle.to_radians().sin_cos();
            ((dy * cs - dx * sn) * s.ratio).hypot(dy * sn + dx * cs)
        } else {
            dx.hypot(dy)
        };
        let n = dist / s.radius * s.dabs[1] + dist / base * s.dabs[0] + dt * s.dabs[2];
        // Broken settings must not keep the app busy forever.
        if n.is_finite() { n.clamp(0.0, 100_000.0) } else { 0.0 }
    }

    /// Moves the pen to `e` in `time` seconds.
    pub fn stroke_to(&mut self, e: Event, time: f64, surface: &mut Surface, branches: &[SymmetryBranch], layer: LayerReader) {
        // A rest longer than five seconds starts MyPaint anew and would tear the line.
        let mut time = time.clamp(0.0001, 4.9);
        let (mut x, mut y) = (e.x, e.y);
        let pressure = e.pressure.max(0.0);
        self.state.edited = e.edited;
        if time > 0.1 && pressure > 0.0 && self.state.pressure == 0.0 && !self.is_new {
            self.stroke_to(Event { pressure: 0.0, ..e }, time - 0.0001, surface, branches, layer);
            time = 0.0001;
        }
        if self.skip > 0.001 {
            self.skip -= (self.skip_last.0 - x).hypot(self.skip_last.1 - y);
            self.skip_last = (x, y);
            self.skipped_time += time;
            time = self.skipped_time;
            if self.skip > 0.001 && !self.is_new {
                return;
            }
            self.skip = 0.0;
            self.skipped_time = 0.0;
        }
        let noise = self.base(S::RADIUS).exp() * self.base(S::TRACKING_NOISE);
        if noise > 0.001 {
            self.skip = 0.5 * noise;
            self.skip_last = (x, y);
            x += noise * self.random.gauss();
            y += noise * self.random.gauss();
        }
        let (mut declination, mut ascension, mut declination_xy) = (90.0, 0.0, (90.0, 90.0));
        if e.tilt != (0.0, 0.0) {
            let (tx, ty) = (e.tilt.0.clamp(-1.0, 1.0), e.tilt.1.clamp(-1.0, 1.0));
            ascension = (-tx).atan2(ty).to_degrees();
            declination = 90.0 - tx.hypot(ty) * 60.0;
            declination_xy = (tx * 60.0, ty * 60.0);
        }
        if self.is_new {
            self.is_new = false;
            self.random_input = self.random.next();
            self.state = State { x, y, pressure, actual: (x, y), stroke: 1.0, flip: -1.0, edited: e.edited, ..State::default() };
            return;
        }
        let k = 1.0 - decay(self.base(S::SLOW_TRACKING), 100.0 * time as f32);
        x = self.state.x + (x - self.state.x) * k;
        y = self.state.y + (y - self.state.y) * k;

        let way = |s: &State, part: f32| Target {
            x: part * (x - s.x),
            y: part * (y - s.y),
            pressure: part * (pressure - s.pressure),
            declination: part * (declination - s.declination),
            ascension: part * turn(s.ascension, ascension),
            declination_xy: (
                part * (declination_xy.0 - s.declination_xy.0),
                part * (declination_xy.1 - s.declination_xy.1),
            ),
            barrel: part * turn(s.barrel, e.barrel * 360.0),
        };
        let mut left = time as f32;
        let mut moved = self.state.partial_dabs;
        let mut todo = self.dabs_to(x, y, left);
        while moved + todo >= 1.0 {
            let ddab = if moved > 0.0 { 1.0 - moved } else { 1.0 };
            moved = 0.0;
            let part = (ddab / todo).min(1.0);
            let dt = part * left;
            self.step(ddab, way(&self.state, part), dt);
            self.state.flip *= -1.0;
            self.draw(surface, branches, layer);
            self.random_input = self.random.next();
            left -= dt;
            todo = self.dabs_to(x, y, left);
        }
        self.step(todo, way(&self.state, 1.0), left);
        self.state.partial_dabs = moved + todo;
    }

    /// A tap that never moved still leaves a mark.
    pub fn dot(&mut self, surface: &mut Surface, branches: &[SymmetryBranch], layer: LayerReader) {
        self.draw(surface, branches, layer);
    }
}
