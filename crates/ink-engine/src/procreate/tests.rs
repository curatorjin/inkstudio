use super::spec::{ProcreateGrain, ProcreateTaper};
use super::*;
use crate::krita::info::PenPoint;

fn brush(spec: ProcreateBrushSpec) -> NativeBrushConfig {
    NativeBrushConfig {
        size: 40.0,
        opacity: 1.0,
        flow: 1.0,
        hardness: 1.0,
        spacing: 0.05,
        thickness: 1.0,
        use_pressure: true,
        fg_color: [1.0, 0.0, 0.0],
        bg_color: [1.0; 3],
        procreate: Some(Box::new(spec)),
        ..NativeBrushConfig::default()
    }
}

fn line(from: f64, to: f64, pressure: f64) -> Vec<PenPoint> {
    (0..=40)
        .map(|i| {
            let x = from + (to - from) * f64::from(i) / 40.0;
            PenPoint {
                x,
                y: 64.0,
                pressure,
                x_tilt: 0.0,
                y_tilt: 0.0,
                rotation: 0.0,
                tangential: 0.0,
                time: f64::from(i) * 4.0,
                speed: 0.0,
                ..Default::default()
            }
        })
        .collect()
}

/// Paints on a 256 × 128 canvas filled with `under`.
fn paint(b: &NativeBrushConfig, pen: &[PenPoint], under: Option<[u8; 4]>) -> Vec<u8> {
    let target = crate::cpu::stroke::CpuStrokeTarget::Raster;
    let mut s = ProcreateStroke::new(b, target, false, false, None, 255, 256, 128, &[], 7).expect("pictures");
    let read = |_: TileCoord| under.map(|p| p.repeat(256 * 256));
    s.set_length(pen);
    let mut touched = s.stamp(pen, &read);
    touched.extend(s.finish(&read));
    for c in &touched {
        s.set_base_rgba(*c, read(*c));
    }
    s.commit_all_tiles().into_iter().find(|(c, _)| *c == TileCoord::new(0, 0)).map(|t| t.1).unwrap_or_default()
}

fn at(px: &[u8], x: usize, y: usize) -> [u8; 4] {
    let i = (y * 256 + x) * 4;
    [px[i], px[i + 1], px[i + 2], px[i + 3]]
}

fn width(px: &[u8], x: usize) -> usize {
    (0..128).filter(|y| at(px, x, *y)[3] > 127).count()
}

#[test]
fn plain_round_stroke_is_solid_and_as_wide_as_the_size() {
    let px = paint(&brush(ProcreateBrushSpec::default()), &line(40.0, 200.0, 1.0), None);
    assert_eq!(at(&px, 120, 64), [255, 0, 0, 255]);
    assert!(width(&px, 120).abs_diff(40) <= 1, "{}", width(&px, 120));
    assert_eq!(at(&px, 120, 90)[3], 0);
}

#[test]
fn a_tap_leaves_one_stamp() {
    let px = paint(&brush(ProcreateBrushSpec::default()), &line(100.0, 200.0, 1.0)[..1], None);
    assert_eq!(at(&px, 100, 64)[3], 255);
}

#[test]
fn pressure_and_taper_make_the_stroke_thinner() {
    let mut spec = ProcreateBrushSpec::default();
    spec.pressure_size.amount = 1.0;
    let half = paint(&brush(spec.clone()), &line(40.0, 200.0, 0.5), None);
    assert!((14..=26).contains(&width(&half, 120)), "{}", width(&half, 120));
    let mut off = brush(spec);
    off.use_pressure = false;
    assert!(width(&paint(&off, &line(40.0, 200.0, 0.5), None), 120) >= 39);

    let tapered = ProcreateBrushSpec {
        taper: ProcreateTaper { start: 0.5, end: 0.5, size: 1.0, opacity: 0.0, tip: 0.0 },
        ..Default::default()
    };
    assert!(tapered.needs_length());
    let px = paint(&brush(tapered), &line(40.0, 200.0, 1.0), None);
    assert!(width(&px, 48) < width(&px, 120) && width(&px, 192) < width(&px, 120));
}

#[test]
fn light_glaze_does_not_build_up() {
    let alpha = |rendering: &str| {
        let mut spec = ProcreateBrushSpec { rendering: rendering.into(), ..Default::default() };
        spec.pressure_opacity.amount = 1.0;
        at(&paint(&brush(spec), &line(40.0, 200.0, 0.5), None), 120, 64)[3]
    };
    let light = alpha("lightGlaze");
    assert!((115..=135).contains(&light), "{light}");
    assert!(alpha("intenseGlaze") > 240);
}

#[test]
fn canvas_grain_stays_in_place() {
    let mut stripes = Vec::new();
    for i in 0..16 * 16 {
        let v = if i % 16 < 8 { 255 } else { 0 };
        stripes.extend([v, v, v, 255]);
    }
    crate::krita::resources::insert("procreate-test-stripes", 16, 16, &stripes);
    let grain = ProcreateGrain { image: "procreate-test-stripes".into(), texturized: true, scale: 2.0, ..Default::default() };
    let b = brush(ProcreateBrushSpec { grain: Some(grain), ..Default::default() });
    let (one, two) = (paint(&b, &line(40.0, 200.0, 1.0), None), paint(&b, &line(47.0, 190.0, 1.0), None));
    let row = |px: &[u8]| (80..160).map(|x| at(px, x, 64)[3]).collect::<Vec<_>>();
    assert_eq!(row(&one), row(&two));
    assert!(row(&one).contains(&255) && row(&one).contains(&0));
}

#[test]
fn missing_pictures_stop_the_stroke() {
    let mut spec = ProcreateBrushSpec::default();
    spec.shape.image = "not here".into();
    let target = crate::cpu::stroke::CpuStrokeTarget::Raster;
    assert!(ProcreateStroke::new(&brush(spec), target, false, false, None, 255, 64, 64, &[], 1).is_none());
}

#[test]
fn wet_paint_takes_color_from_the_canvas() {
    let mut spec = ProcreateBrushSpec::default();
    (spec.wet.dilution, spec.wet.pull, spec.wet.charge) = (0.6, 0.7, 0.5);
    let blue = |spec: ProcreateBrushSpec| at(&paint(&brush(spec), &line(40.0, 200.0, 1.0), Some([0, 0, 255, 255])), 150, 64)[2];
    let mut thin = spec.clone();
    thin.wet.dilution = 0.9;
    let dry = ProcreateBrushSpec::default();
    let (a, b, c) = (blue(dry), blue(spec), blue(thin));
    assert!(a == 0 && b > 20 && c > b, "{a} {b} {c}");
}

#[test]
fn second_brush_cuts_into_the_first() {
    let dual = super::spec::ProcreateDual { mode: "multiply".into(), size: 0.5, ..Default::default() };
    let b = brush(ProcreateBrushSpec { dual: Some(Box::new(dual)), ..Default::default() });
    let px = paint(&b, &line(40.0, 200.0, 1.0), None);
    assert!(width(&px, 120).abs_diff(20) <= 1, "{}", width(&px, 120));
}

#[test]
fn eraser_and_colors() {
    let mut b = brush(ProcreateBrushSpec::default());
    b.is_eraser = true;
    assert_eq!(at(&paint(&b, &line(40.0, 200.0, 1.0), Some([9, 9, 9, 255])), 120, 64)[3], 0);

    let mut spec = ProcreateBrushSpec::default();
    spec.color.stamp = [1.0, 0.0, 0.0, 0.0, 0.0];
    let px = paint(&brush(spec), &line(40.0, 200.0, 1.0), None);
    let seen: std::collections::HashSet<_> = (50..190).map(|x| at(&px, x, 64)).collect();
    assert!(seen.len() > 10 && seen.iter().all(|p| p[3] == 255));
}
