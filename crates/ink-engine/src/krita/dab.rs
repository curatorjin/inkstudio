//! One brush at work: turns pen movement into rendered dabs (`KisBrushOp`, `KisDabCacheBase`).

use super::brush::{Dab, Tip, APPLY_STAMP};
use super::info::{normalize_angle, step_towards, CurveOption, DabInfo, DistanceInfo, PenPoint, Rng, Spacing};
use super::qimage::DabShape;
use super::resources;
use super::spec::KritaBrushSpec;
use super::texture::Texture;
use std::cell::RefCell;
use std::collections::HashMap;
use std::f64::consts::PI;
use std::rc::Rc;
use std::sync::Arc;

/// The user-editable part of the brush.
#[derive(Debug, Clone, Copy)]
pub struct LiveSettings {
    pub size: f64,
    pub opacity: f64,
    pub flow: f64,
    pub spacing: f64,
    /// Tip angle in radians.
    pub angle: f64,
    pub ratio: f64,
    pub fg: [u8; 3],
    pub bg: [u8; 3],
}

/// Random numbers of a stroke, shared by the main and the masking brush.
#[derive(Clone)]
pub struct StrokeRandom {
    pub rng: Rc<RefCell<Rng>>,
    pub per_stroke: Rc<RefCell<HashMap<String, f64>>>,
}

impl StrokeRandom {
    pub fn new(seed: u64) -> Self {
        Self { rng: Rc::new(RefCell::new(Rng::new(seed))), per_stroke: Rc::default() }
    }
}

/// A dab on its way to the canvas.
#[derive(Clone)]
pub struct PlacedDab {
    pub dab: Arc<Dab>,
    pub x: i32,
    pub y: i32,
    pub opacity: f32,
    pub flow: f32,
    pub average: f32,
}

/// Values the smudge engine needs besides the dab.
pub struct SmudgeRates {
    pub radius: f64,
    pub color: f64,
    pub smudge: f64,
    pub max_smudge: f64,
    pub opacity: f64,
    pub thickness: f64,
    pub paint: [u8; 4],
}

struct Options {
    size: CurveOption,
    opacity: CurveOption,
    flow: CurveOption,
    ratio: CurveOption,
    rotation: CurveOption,
    softness: CurveOption,
    spacing: CurveOption,
    scatter: CurveOption,
    sharpness: CurveOption,
    mirror: CurveOption,
    mix: CurveOption,
    darken: CurveOption,
    hsv: [CurveOption; 3],
    rate: CurveOption,
    texture: CurveOption,
    lightness: CurveOption,
    smudge_rate: CurveOption,
    color_rate: CurveOption,
    smudge_radius: CurveOption,
    thickness: CurveOption,
    gradient: CurveOption,
}

#[derive(Clone, Copy)]
struct DabKey {
    color: [u8; 4],
    angle: f64,
    w: i64,
    h: i64,
    sub: (f64, f64),
    softness: f64,
    lightness: f64,
    ratio: f64,
    index: usize,
    mirror: (bool, bool),
}

/// (angle, size fraction, subpixel, softness, lightness, ratio) a cached dab may be off by.
const PRECISION: [[f64; 6]; 5] = [
    [PI / 180.0, 0.05, 1.0, 0.01, 0.01, 0.05],
    [PI / 180.0, 0.01, 1.0, 0.01, 0.01, 0.01],
    [PI / 180.0, 0.0, 1.0, 0.01, 0.01, 1e-6],
    [PI / 180.0, 0.0, 0.5, 0.01, 0.01, 1e-6],
    [1e-6, 0.0, 1e-6, 1e-6, 1e-6, 1e-6],
];

impl DabKey {
    fn close(&self, o: &Self, level: usize) -> bool {
        let p = &PRECISION[level.min(4)];
        let size = |a: i64, b: i64| (a - b).abs() <= (p[1] * a as f64) as i64;
        self.color == o.color
            && (self.angle - o.angle).abs() <= p[0]
            && size(self.w, o.w)
            && size(self.h, o.h)
            && (self.sub.0 - o.sub.0).abs() <= p[2]
            && (self.sub.1 - o.sub.1).abs() <= p[2]
            && (self.softness - o.softness).abs() <= p[3]
            && (self.lightness - o.lightness).abs() <= p[4]
            && (self.ratio - o.ratio).abs() <= p[5]
            && self.index == o.index
            && self.mirror == o.mirror
    }
}

struct Cached {
    key: DabKey,
    original: Arc<Dab>,
    finished: Arc<Dab>,
}

pub struct BrushOp {
    pub tip: Tip,
    opt: Options,
    spec: KritaBrushSpec,
    fg: [u8; 3],
    bg: [u8; 3],
    texture: Option<Texture>,
    pub dist: DistanceInfo,
    random: StrokeRandom,
    cache: Option<Cached>,
    average: f64,
    seq: i32,
    /// Opacity strength belongs to the dab (not to the finished stroke).
    dab_opacity_strength: bool,
    /// Smearing places dabs on whole pixels.
    whole_pixels: bool,
    /// Waiting pixels of `pixel_line`.
    pixels: Vec<(i32, i32)>,
}

pub fn split(v: f64) -> (i32, f64) {
    let i = v.floor();
    (i as i32, v - i)
}
/// `qRound`.
pub fn qround(v: f64) -> i32 {
    (v + 0.5).floor() as i32
}

impl BrushOp {
    pub fn new(
        spec: &KritaBrushSpec,
        live: LiveSettings,
        dab_opacity_strength: bool,
        random: StrokeRandom,
    ) -> Option<Self> {
        let images = if spec.tip.auto { Vec::new() } else { resources::tip_images(&spec.tip)? };
        let mut tip_spec = spec.tip.clone();
        tip_spec.ratio = live.ratio;
        let tip = Tip::new(&tip_spec, live.size.max(0.01), live.angle, live.spacing, &images)?;
        let get = |id: &str| spec.options.get(id).map_or_else(|| CurveOption::off(id), |o| CurveOption::new(id, o));
        let mut opt = Options {
            size: get("Size"),
            opacity: get("Opacity"),
            flow: get("Flow"),
            ratio: get("Ratio"),
            rotation: get("Rotation"),
            softness: get("Softness"),
            spacing: get("Spacing"),
            scatter: get("Scatter"),
            sharpness: get("Sharpness"),
            mirror: get("Mirror"),
            mix: get("Mix"),
            darken: get("Darken"),
            hsv: [get("h"), get("s"), get("v")],
            rate: get("Rate"),
            texture: get("Texture/Strength/"),
            lightness: get("LightnessStrength"),
            smudge_rate: get("SmudgeRate"),
            color_rate: get("ColorRate"),
            smudge_radius: get("SmudgeRadius"),
            thickness: get("PaintThickness"),
            gradient: get("Gradient"),
        };
        // These two have no checkbox in Krita; their strength is the brush's own slider.
        opt.opacity.checked = true;
        opt.opacity.strength = live.opacity;
        opt.flow.checked = true;
        opt.flow.strength = live.flow;
        let texture = match &spec.texture {
            Some(t) => {
                let img = resources::image(&t.image)?;
                Some(Texture::new(t, &img, &mut random.rng.borrow_mut()))
            }
            None => None,
        };
        let whole_pixels = spec.smudge.as_ref().is_some_and(|s| !s.dulling);
        Some(Self {
            tip,
            opt,
            spec: spec.clone(),
            fg: live.fg,
            bg: live.bg,
            texture,
            dist: DistanceInfo::default(),
            random,
            cache: None,
            average: 0.0,
            seq: 0,
            dab_opacity_strength,
            whole_pixels,
            pixels: Vec::new(),
        })
    }

    /// Locks the drawing angle and forgets the previous position: the stroke starts at `at`.
    pub fn start_at(&mut self, at: (f64, f64)) {
        self.dist.last_pos = at;
    }

    /// `KisPaintOp::paintLine`; `paint` places the dab and returns the spacing to the next one.
    pub fn line(&mut self, a: &PenPoint, b: &PenPoint, mut paint: impl FnMut(&mut Self, &PenPoint, Option<f64>) -> Spacing) {
        if self.draws_pixels() {
            self.pixel_line(a, b);
            return;
        }
        let mut p = *a;
        while let Some(t) = self.dist.next_point(&p, b) {
            p = p.mix(b, t);
            if let Some(step) = self.opt.rotation.fan_step.filter(|_| self.opt.rotation.checked) {
                if self.dist.last_info.is_some() {
                    self.fan(&p, step, &mut paint);
                }
            }
            self.dab(&p, None, &mut paint);
        }
    }

    /// Krita draws the smallest pixel brush as a plain line of pixels, whatever the pressure.
    fn draws_pixels(&self) -> bool {
        self.opt.sharpness.checked && self.spec.smudge.is_none() && self.tip.is_one_pixel()
    }

    /// `KisPainter::drawDDALine`.
    fn pixel_line(&mut self, a: &PenPoint, b: &PenPoint) {
        let (mut x, mut y) = (a.x.floor() as i32, a.y.floor() as i32);
        let (x2, y2) = (b.x.floor() as i32, b.y.floor() as i32);
        let (xd, yd) = (x2 - x, y2 - y);
        self.pixels.push((x, y));
        let mut m = if xd == 0 { 2.0f32 } else { yd as f32 / xd as f32 };
        let (mut fx, mut fy) = (x as f32, y as f32);
        let near = |v: f32| (v + 0.5).floor() as i32;
        if m.abs() > 1.0 {
            let inc = if yd > 0 { 1 } else { -1 };
            m = if xd == 0 { 0.0 } else { inc as f32 / m };
            while y != y2 {
                y += inc;
                fx += m;
                x = near(fx);
                self.pixels.push((x, y));
            }
        } else {
            let inc = if xd > 0 { 1 } else { -1 };
            m *= inc as f32;
            while x != x2 {
                x += inc;
                fy += m;
                y = near(fy);
                self.pixels.push((x, y));
            }
        }
    }

    /// The pixels of `pixel_line` since the last call, as dabs of one pixel.
    pub fn take_pixels(&mut self) -> Vec<PlacedDab> {
        if self.pixels.is_empty() {
            return Vec::new();
        }
        let [r, g, b] = self.fg;
        let dab = Arc::new(Dab { w: 1, h: 1, px: vec![[r, g, b, 255]] });
        std::mem::take(&mut self.pixels)
            .into_iter()
            .map(|(x, y)| PlacedDab { dab: Arc::clone(&dab), x, y, opacity: 1.0, flow: 1.0, average: 1.0 })
            .collect()
    }

    fn dab(
        &mut self,
        p: &PenPoint,
        angle: Option<f64>,
        paint: &mut impl FnMut(&mut Self, &PenPoint, Option<f64>) -> Spacing,
    ) {
        let spacing = paint(self, p, angle);
        let random = self.random.clone();
        let dist = self.dist.clone();
        let info = DabInfo { p: *p, dist: &dist, angle_override: angle, rng: &random.rng, stroke_random: &random.per_stroke };
        if self.dist.locked_angle.is_none() {
            self.dist.locked_angle = Some(info.drawing_angle(false));
        }
        self.dist.register(&info, spacing);
    }

    /// Extra dabs that turn the tip around a sharp corner.
    fn fan(
        &mut self,
        p: &PenPoint,
        step: f64,
        paint: &mut impl FnMut(&mut Self, &PenPoint, Option<f64>) -> Spacing,
    ) {
        let Some(from) = self.dist.last_info else { return };
        let target = super::info::direction(self.dist.last_pos, (p.x, p.y), self.dist.last_angle);
        let mut angle = self.dist.last_angle;
        let full = super::info::shortest_angle(target, angle);
        let mut i = 0.0;
        while super::info::shortest_angle(target, angle) > step {
            let at = from.mix(p, (step * i / full).min(1.0));
            i += 1.0;
            angle = step_towards(angle, step, target);
            self.dab(&at, Some(angle), paint);
        }
    }

    fn info<'a>(&self, p: &PenPoint, angle: Option<f64>, dist: &'a DistanceInfo, r: &'a StrokeRandom) -> DabInfo<'a> {
        DabInfo { p: *p, dist, angle_override: angle, rng: &r.rng, stroke_random: &r.per_stroke }
    }

    fn mirror(&self, i: &DabInfo) -> (bool, bool) {
        if self.opt.mirror.checked
            && (self.spec.mirror_x || self.spec.mirror_y)
            && self.opt.mirror.size_like(i, true) >= 0.5
        {
            (self.spec.mirror_x, self.spec.mirror_y)
        } else {
            (false, false)
        }
    }

    fn spacing(&self, i: &DabInfo, scale: f64, rotation: f64) -> Spacing {
        let mirror = self.mirror(i);
        let (w, h) = self.tip.characteristic_size(DabShape::new(scale, 1.0, 0.0));
        let auto = |v: f64, c: f64| c * if v < 1.0 { v } else { v.sqrt() };
        let one = |v: f64| match self.tip.auto_spacing {
            Some(c) => auto(v, c),
            None => v * self.tip.spacing,
        };
        let extra = self.opt.spacing.factor(i);
        let airbrush = self.spec.airbrush_rate > 0.0;
        let interval = airbrush.then(|| {
            let rate = self.opt.rate.factor(i);
            if rate <= 0.0 { 320_000.0 } else { 1000.0 / self.spec.airbrush_rate / rate }
        });
        let distance = !(airbrush && self.spec.airbrush_ignore_spacing);
        if self.spec.isotropic_spacing {
            let s = one(w.max(h)) * extra;
            return Spacing { distance, x: s, y: s, rotation: 0.0, flipped: false, interval };
        }
        Spacing { distance, x: one(w) * extra, y: one(h) * extra, rotation, flipped: mirror.0 != mirror.1, interval }
    }

    fn rotation(&self, i: &DabInfo) -> f64 {
        if !self.opt.rotation.checked {
            return 0.0;
        }
        normalize_angle((1.0 - self.opt.rotation.rotation_like(i, 0.0, -1.0)) * PI)
    }

    fn scatter(&self, i: &DabInfo, shape: DabShape) -> (f64, f64) {
        let (ax, ay) = (self.spec.scatter_x, self.spec.scatter_y);
        if !self.opt.scatter.checked || !(ax || ay) {
            return (i.p.x, i.p.y);
        }
        let (w, h) = self.tip.first_mask_size(shape);
        let k = w.max(h) as f64 * self.opt.scatter.size_like(i, true);
        let jitter = (2.0 * i.random() - 1.0) * k;
        if ax && ay {
            let y = (2.0 * i.random() - 1.0) * k;
            return (i.p.x + jitter, i.p.y + y);
        }
        let (s, c) = i.drawing_angle(false).sin_cos();
        if ax { (i.p.x + c * jitter, i.p.y + s * jitter) } else { (i.p.x - s * jitter, i.p.y + c * jitter) }
    }

    fn gradient_at(&self, t: f64) -> [u8; 4] {
        let c: [u8; 3] = std::array::from_fn(|i| {
            let (a, b) = (f64::from(self.fg[i]), f64::from(self.bg[i]));
            (a + (b - a) * t).round() as u8
        });
        [c[0], c[1], c[2], 255]
    }

    fn color(&self, i: &DabInfo) -> [u8; 4] {
        let mix = self.opt.mix.factor(i);
        let mut c = match self.spec.color_source.as_str() {
            "gradient" => self.gradient_at(mix),
            "uniform_random" | "total_random" => std::array::from_fn(|k| if k == 3 { 255 } else { (i.random() * 255.0) as u8 }),
            _ => {
                let w = if mix == 1.0 { 255 } else { (mix * 256.0) as i32 };
                let c: [u8; 3] = std::array::from_fn(|k| {
                    ((i32::from(self.bg[k]) * (255 - w) + i32::from(self.fg[k]) * w + 127) / 255).clamp(0, 255) as u8
                });
                [c[0], c[1], c[2], 255]
            }
        };
        if self.opt.darken.checked {
            let shade = (255.0 - 255.0 * self.opt.darken.size_like(i, true)) as i32;
            for v in &mut c[..3] {
                *v = (i32::from(*v) * shade / 255).clamp(0, 255) as u8;
            }
        }
        self.hsv(i, c)
    }

    fn hsv(&self, i: &DabInfo, c: [u8; 4]) -> [u8; 4] {
        let [h, s, v] = &self.opt.hsv;
        if !(h.checked || s.checked || v.checked) {
            return c;
        }
        let around = |o: &CurveOption| {
            if o.checked { (o.size_like(i, true) * o.strength + 0.5 - o.strength * 0.5) * 2.0 - 1.0 } else { 0.0 }
        };
        let dh = if h.checked { h.rotation_like(i, 0.0, 1.0) } else { 0.0 };
        let (ds, dv) = (around(s), around(v));
        hsv_shift(c, dh as f32, ds as f32, dv as f32)
    }

    /// `KisBrushOp::paintAt`.
    pub fn paint_at(&mut self, p: &PenPoint, angle: Option<f64>) -> (Option<PlacedDab>, Spacing) {
        let (dist, r) = (self.dist.clone(), self.random.clone());
        let i = self.info(p, angle, &dist, &r);
        if !self.tip.can_paint(&i) {
            return (None, Spacing { x: 1.0, y: 1.0, ..Spacing::default() });
        }
        let scale = self.opt.size.factor(&i) * (1.0 + p.grow);
        if self.tip.too_small(scale) {
            return (None, Spacing::default());
        }
        let rotation = self.rotation(&i);
        let shape = DabShape::new(scale, self.opt.ratio.factor(&i), rotation);
        let at = self.scatter(&i, shape);
        let opacity = self.opt.opacity.size_like(&i, self.dab_opacity_strength) * (1.0 - p.fade);
        let flow = self.opt.flow.factor(&i);
        let softness = self.opt.softness.factor(&i);
        let lightness = self.opt.lightness.factor(&i);
        let color = self.color(&i);
        let (dab, x, y) = self.fetch(&i, at, shape, color, softness, lightness, false);
        self.average = if self.average < opacity { opacity } else { 0.1 * opacity + 0.9 * self.average };
        let spacing = self.spacing(&i, scale, rotation);
        let placed =
            PlacedDab { dab, x, y, opacity: opacity as f32, flow: flow as f32, average: self.average as f32 };
        (Some(placed), spacing)
    }

    /// The first half of `KisColorSmudgeOp::paintAt`: mask dab plus rates.
    pub fn smudge_at(&mut self, p: &PenPoint, angle: Option<f64>, raw_image: bool) -> (Option<(PlacedDab, SmudgeRates)>, Spacing) {
        let (dist, r) = (self.dist.clone(), self.random.clone());
        let i = self.info(p, angle, &dist, &r);
        if !self.tip.can_paint(&i) {
            return (None, Spacing { x: 1.0, y: 1.0, ..Spacing::default() });
        }
        let scale = self.opt.size.factor(&i) * (1.0 + p.grow);
        let rotation = self.rotation(&i);
        if self.tip.too_small(scale) {
            return (None, Spacing::default());
        }
        let shape = DabShape::new(scale, self.opt.ratio.factor(&i), rotation);
        let at = self.scatter(&i, shape);
        let radius = if self.opt.smudge_radius.checked { self.opt.smudge_radius.size_like(&i, true) } else { 0.0 };
        let spacing = self.spacing(&i, scale, rotation);
        let thickness = self.opt.thickness.factor(&i);
        let (dab, x, y) = self.fetch(&i, at, shape, [0, 0, 0, 255], 1.0, thickness, raw_image);
        let color = if self.opt.color_rate.checked { self.opt.color_rate.size_like(&i, true) } else { 0.0 };
        let smudge = self.opt.smudge_rate.factor(&i);
        let opacity = self.opt.opacity.size_like(&i, true) * (1.0 - p.fade);
        let mut paint = [self.fg[0], self.fg[1], self.fg[2], 255];
        if self.opt.gradient.checked {
            paint = self.gradient_at(self.opt.gradient.size_like(&i, true));
        }
        let rates = SmudgeRates {
            radius,
            color,
            smudge,
            max_smudge: self.opt.smudge_rate.strength,
            opacity,
            thickness,
            paint: self.hsv(&i, paint),
        };
        let placed = PlacedDab { dab, x, y, opacity: 1.0, flow: 1.0, average: 1.0 };
        (Some((placed, rates)), spacing)
    }

    /// Renders the dab or takes the previous one when it is close enough.
    #[allow(clippy::too_many_arguments)]
    fn fetch(
        &mut self,
        i: &DabInfo,
        at: (f64, f64),
        shape: DabShape,
        color: [u8; 4],
        softness: f64,
        lightness: f64,
        raw_image: bool,
    ) -> (Arc<Dab>, i32, i32) {
        self.tip.prepare(self.seq, i);
        self.seq += 1;
        let mirror = self.mirror(i);
        let mut shape = shape;
        if mirror.0 != mirror.1 {
            shape.rotation = 2.0 * PI - shape.rotation;
        }
        // Where the dab goes.
        let hot = self.tip.hot_spot(shape);
        let pt = (at.0 - hot.0, at.1 - hot.1);
        let sharp = &self.opt.sharpness;
        let ((mut x, sx), (mut y, sy)) = if sharp.checked && self.spec.sharpness_align && sharp.strength > 0.0 {
            let k = sharp.size_like(i, true);
            let (rx, ry) = (qround(pt.0), qround(pt.1));
            if (k - 1.0).abs() < 1e-12 {
                ((rx, 0.0), (ry, 0.0))
            } else {
                (split(k * f64::from(rx) + (1.0 - k) * pt.0), split(k * f64::from(ry) + (1.0 - k) * pt.1))
            }
        } else {
            (split(pt.0), split(pt.1))
        };
        let mut sub = if self.whole_pixels { (0.0, 0.0) } else { (sx, sy) };
        let (mut w, mut h) = self.tip.mask_size(shape, sub);
        if mirror.0 {
            sub.0 = split(-(at.0 + hot.0)).1;
            w = self.tip.mask_size(shape, sub).0;
            x = qround(at.0 + sub.0 + hot.0) - w as i32;
        }
        if mirror.1 {
            sub.1 = split(-(at.1 + hot.1)).1;
            h = self.tip.mask_size(shape, sub).1;
            y = qround(at.1 + sub.1 + hot.1) - h as i32;
        }
        let key = DabKey {
            color,
            angle: shape.rotation,
            w: w as i64,
            h: h as i64,
            sub,
            softness,
            lightness,
            ratio: shape.ratio,
            index: self.tip.index(),
            mirror,
        };
        let imprecise = self.spec.smudge.is_none()
            && (self.opt.scatter.checked || self.opt.rotation.checked || self.spec.airbrush_rate > 0.0)
            || self.opt.mirror.checked
            || self.texture.is_some();
        let level = if self.spec.auto_precision {
            if w.min(h) < 30 || !imprecise { 5 } else { 3 }
        } else {
            usize::from(self.spec.precision.clamp(1, 5))
        };
        let post = self.texture.is_some() || self.opt.sharpness.checked;
        let reusable = self.tip.supports_caching() && self.spec.color_source != "total_random";
        if reusable && self.cache.as_ref().is_some_and(|c| key.close(&c.key, level - 1)) {
            let (original, finished) = {
                let c = self.cache.as_ref().expect("checked above");
                (Arc::clone(&c.original), Arc::clone(&c.finished))
            };
            if self.spec.smudge.is_some() {
                x -= (original.w as i32 - w as i32) / 2;
                y -= (original.h as i32 - h as i32) / 2;
            }
            let dab = if post { Arc::new(self.finish(&original, x, y, i)) } else { finished };
            return self.recentered(dab, x, y, w, h);
        }
        let mut dab = if raw_image {
            self.tip.render_image(shape, sub)
        } else {
            let gradient = |t: f64| self.gradient_at(t);
            self.tip.render(shape, sub, color, softness, lightness, &gradient, &mut i.rng.borrow_mut())
        };
        if self.spec.color_source == "total_random" && self.tip.application != APPLY_STAMP {
            let mut rng = i.rng.borrow_mut();
            for px in &mut dab.px {
                let v = rng.next_u64();
                *px = [v as u8, (v >> 8) as u8, (v >> 16) as u8, px[3]];
            }
        }
        flip(&mut dab, mirror);
        let original = Arc::new(dab);
        let finished = if post { Arc::new(self.finish(&original, x, y, i)) } else { Arc::clone(&original) };
        self.cache = Some(Cached { key, original, finished: Arc::clone(&finished) });
        self.recentered(finished, x, y, w, h)
    }

    /// `KisDabRenderingJob::dstDabOffset`: the picture may differ from the expected size.
    fn recentered(&self, dab: Arc<Dab>, x: i32, y: i32, w: usize, h: usize) -> (Arc<Dab>, i32, i32) {
        if self.spec.smudge.is_some() {
            return (dab, x, y);
        }
        let shift = |want: usize, real: usize| qround((want as f64 - real as f64) / 2.0);
        let (dx, dy) = (shift(w, dab.w), shift(h, dab.h));
        (dab, x + dx, y + dy)
    }

    /// `postProcessDab`: sharpness threshold, then texture.
    fn finish(&self, dab: &Dab, x: i32, y: i32, i: &DabInfo) -> Dab {
        let mut dab = dab.clone();
        if self.opt.sharpness.checked {
            let threshold = self.opt.sharpness.size_like(i, true);
            let tolerance = (255.0 - threshold * 255.0) as i32;
            let low = (100 - self.spec.sharpness_softness) * tolerance / 100;
            for px in &mut dab.px {
                let a = i32::from(px[3]);
                if a > tolerance {
                    px[3] = 255;
                } else if a <= low {
                    px[3] = 0;
                }
            }
        }
        if let Some(t) = &self.texture {
            let strength = self.opt.texture.factor(i);
            t.apply(&mut dab, x, y, strength, &|v| self.gradient_at(v));
        }
        dab
    }
}

fn flip(dab: &mut Dab, (x, y): (bool, bool)) {
    if x {
        for row in dab.px.chunks_mut(dab.w) {
            row.reverse();
        }
    }
    if y {
        for row in 0..dab.h / 2 {
            for col in 0..dab.w {
                dab.px.swap(row * dab.w + col, (dab.h - 1 - row) * dab.w + col);
            }
        }
    }
}

/// Krita's HSV adjustment of one color; all shifts -1..=1.
pub fn hsv_shift(c: [u8; 4], dh: f32, ds: f32, dv: f32) -> [u8; 4] {
    let [r, g, b] = [c[0], c[1], c[2]].map(|v| f32::from(v) / 255.0);
    let (hi, lo) = (r.max(g).max(b), r.min(g).min(b));
    let mut chroma = hi - lo;
    let mut v = hi;
    let mut h = 0.0;
    if v <= 1e-9 {
        chroma = 0.0;
        v = if dv < 0.0 { v * (dv + 1.0) } else { v + dv * (1.0 - v) };
    } else {
        if chroma > 1e-9 {
            h = if r == hi {
                (g - b) / chroma
            } else if g == hi {
                2.0 + (b - r) / chroma
            } else {
                4.0 + (r - g) / chroma
            };
            h = (h * 60.0 + dh * 180.0).rem_euclid(360.0);
            chroma = if ds > 0.0 { (chroma * (1.0 + ds + 2.0 * ds * ds)).min(1.0) } else { chroma * (ds + 1.0) };
        }
        let target = if dv > 0.0 { 1.0 } else { 0.0 };
        v = (v + dv.abs() * (target - v)).clamp(0.0, 1.0);
        chroma = (chroma - dv.abs() * chroma).min(v);
    }
    if v <= 1e-9 {
        return [0, 0, 0, c[3]];
    }
    let h = h / 60.0;
    let sextant = h as i32;
    let f = h - sextant as f32;
    let x = if sextant & 1 == 1 { chroma - chroma * f } else { chroma * f };
    let m = v - chroma;
    let rgb = match sextant {
        0 => [v, x + m, m],
        1 => [x + m, v, m],
        2 => [m, v, x + m],
        3 => [m, x + m, v],
        4 => [x + m, m, v],
        _ => [v, m, x + m],
    };
    let q = |v: f32| (v * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
    [q(rgb[0]), q(rgb[1]), q(rgb[2]), c[3]]
}
