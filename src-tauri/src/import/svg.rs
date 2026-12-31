//! Drawing the vector layers of other programs into pixels.

use super::TextInfo;
use resvg::usvg::{FontdbResolver, ImageHrefResolver, Options, Resolvers, Tree};
use std::sync::LazyLock;

static FONTS: LazyLock<FontdbResolver> = LazyLock::new(FontdbResolver::system);

/// Draws an SVG stretched to `width` × `height`, straight RGBA. `None` if it can't be read.
///
/// Images outside of the file are never loaded.
pub fn render(svg: &str, width: u32, height: u32) -> Option<Vec<u8>> {
    let inside_only = ImageHrefResolver { resolve_string: Box::new(|_, _, _| None), ..Default::default() };
    let resolvers = Resolvers { image_href: inside_only, font: &*FONTS };
    let tree = Tree::from_str(svg, &Options::default(), &resolvers).ok()?;
    let mut pixels = resvg::tiny_skia::Pixmap::new(width, height)?;
    let size = tree.size();
    let stretch = resvg::tiny_skia::Transform::from_scale(width as f32 / size.width(), height as f32 / size.height());
    resvg::render(&tree, stretch, &mut pixels.as_mut());
    let mut rgba = pixels.take();
    super::pixels::unpremultiply(&mut rgba);
    Some(rgba)
}

/// The SVG of a text whose first line starts at `x`, `y`, with the turn and stretch of `matrix`.
pub fn text(info: &TextInfo, matrix: [f64; 4], width: u32, height: u32) -> String {
    let clean = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('"', "&quot;");
    let [a, b, c, d] = matrix;
    let turn = if info.vertical { " rotate(90)" } else { "" };
    let [red, green, blue] = info.color;
    let mut svg = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}"><g transform="matrix({a} {b} {c} {d} {} {}){turn}" font-family="{}, sans-serif" font-size="{}" fill="#{red:02x}{green:02x}{blue:02x}" font-weight="{}" font-style="{}">"##,
        info.x,
        info.y,
        clean(&format!("'{}'", info.font.as_deref().unwrap_or("sans-serif").replace('\'', ""))),
        info.size_px,
        if info.bold { "bold" } else { "normal" },
        if info.italic { "italic" } else { "normal" },
    );
    for (row, line) in info.text.lines().enumerate() {
        // The first line lies below the point by about the height of its letters.
        let y = info.size_px * (0.88 + row as f64 * 1.2);
        svg += &format!(r#"<text y="{y}" xml:space="preserve">{}</text>"#, clean(line));
    }
    svg + "</g></svg>"
}
