//! Helpers over `roxmltree`.

use super::damaged;
use roxmltree::{Document, Node, ParsingOptions};

/// Reads the text of an XML file. Krita and SVG files come with a DOCTYPE.
pub fn parse(text: &str) -> Result<Document<'_>, String> {
    let text = text.trim_start_matches('\u{feff}');
    let options = ParsingOptions { allow_dtd: true, ..Default::default() };
    Document::parse_with_options(text, options).map_err(|_| damaged())
}

pub fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

pub fn child<'a, 'i>(node: Node<'a, 'i>, tag: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|n| n.is_element() && n.tag_name().name().eq_ignore_ascii_case(tag))
}

pub fn elements<'a, 'i: 'a>(node: Node<'a, 'i>) -> impl DoubleEndedIterator<Item = Node<'a, 'i>> {
    node.children().filter(|n| n.is_element())
}

pub fn number(node: Node<'_, '_>, name: &str) -> Option<f64> {
    node.attribute(name)?.trim().parse().ok().filter(|v: &f64| v.is_finite())
}

pub fn integer(node: Node<'_, '_>, name: &str) -> Option<i32> {
    number(node, name).map(|v| v.round() as i32)
}

pub fn flag(node: Node<'_, '_>, name: &str) -> bool {
    matches!(node.attribute(name), Some("1" | "true"))
}
