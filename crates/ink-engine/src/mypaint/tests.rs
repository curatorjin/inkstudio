use super::spec::MyPaintSetting;
use super::*;

fn brush(settings: &[(&str, f32)], color: [f32; 3]) -> NativeBrushConfig {
    let mut spec = MyPaintBrushSpec::default();
    for (name, base) in settings.iter().chain(&[("opaque_multiply", 1.0)]) {
        spec.settings.insert((*name).into(), MyPaintSetting { base: *base, ..Default::default() });
    }
    NativeBrushConfig {
        size: 20.0,
        opacity: 1.0,
        flow: 1.0,
        hardness: 0.9,
        fg_color: color,
        use_pressure: true,
        mypaint: Some(Box::new(spec)),
        ..Default::default()
    }
}

fn line(from: f64, to: f64) -> Vec<StrokePoint> {
    (0..=20)
        .map(|i| StrokePoint {
            x: from + (to - from) * f64::from(i) / 20.0,
            y: 50.0,
            pressure: 1.0,
            timestamp_ms: f64::from(i) * 10.0,
            ..Default::default()
        })
        .collect()
}

fn paint(b: &NativeBrushConfig, points: &[StrokePoint], under: [u8; 4]) -> impl Fn(usize, usize) -> [u8; 4] {
    let tile: Vec<u8> = under.repeat(surface::TPX);
    let tiles = paint_points(b, points, 7, 200, 100, |_| Some(tile.clone())).unwrap();
    move |x, y| {
        let t = tiles.iter().find(|(c, _)| (c.tx, c.ty) == (0, 0));
        t.map_or(under, |(_, px)| px[(y * surface::TS as usize + x) * 4..][..4].try_into().unwrap())
    }
}

#[test]
fn a_plain_brush_paints_a_solid_line() {
    let at = paint(&brush(&[], [1.0, 0.0, 0.0]), &line(30.0, 150.0), [0; 4]);
    assert_eq!(at(90, 50), [255, 0, 0, 255]);
    assert_eq!(at(90, 65)[3], 0);
    assert_eq!(at(180, 50)[3], 0);
}

#[test]
fn an_eraser_brush_and_a_tap() {
    let at = paint(&brush(&[("eraser", 1.0)], [0.0; 3]), &line(30.0, 150.0), [10, 20, 30, 255]);
    assert_eq!(at(90, 50)[3], 0);
    assert_eq!(at(90, 80), [10, 20, 30, 255]);
    let at = paint(&brush(&[], [0.0; 3]), &line(60.0, 60.0)[..1], [0; 4]);
    assert!(at(60, 50)[3] > 0);
}

#[test]
fn smudging_keeps_an_even_color() {
    for paint_mode in [0.0, 1.0] {
        let b = brush(&[("smudge", 1.0), ("smudge_length", 0.5), ("paint_mode", paint_mode)], [1.0, 0.0, 0.0]);
        let px = paint(&b, &line(30.0, 150.0), [200, 120, 40, 255])(90, 50);
        for (a, b) in px.iter().zip([200u8, 120, 40, 255]) {
            assert!(a.abs_diff(b) <= 3, "{paint_mode}: {px:?}");
        }
    }
}

#[test]
fn pigments_mix_like_paint() {
    let b = NativeBrushConfig { opacity: 0.5, ..brush(&[("paint_mode", 1.0)], [0.0, 0.0, 1.0]) };
    let [r, g, blue, a] = paint(&b, &line(30.0, 150.0), [255, 255, 0, 255])(90, 50);
    // Blue over yellow turns green. Light would mix to gray, with as much red as green.
    assert!(a == 255 && g > r + 50, "{r} {g} {blue}");
}

#[test]
fn colors_survive_the_way_there_and_back() {
    for c in [[0.2, 0.5, 0.9], [1.0, 0.0, 0.3], [0.4, 0.4, 0.4]] {
        for back in [color::hsv_to_rgb(color::rgb_to_hsv(c)), color::hsl_to_rgb(color::rgb_to_hsl(c))] {
            assert!(c.iter().zip(back).all(|(a, b)| (a - b).abs() < 1e-4), "{c:?} {back:?}");
        }
    }
}
