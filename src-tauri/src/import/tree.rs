//! The layers of a file as a tree, and the shapes of clipping that Ink Studio does another way.

use super::{new_layer, Notes};
use crate::doc_wire::{AssembledLayer, TILE_PIXELS, TILE_SIZE};

pub struct Node {
    pub layer: AssembledLayer,
    /// From top to bottom, for folders.
    pub children: Vec<Node>,
    /// Shows only where any of the layers below it in the folder does: "Inherit Alpha" of Krita
    /// and `src-atop` of OpenRaster. Clipping in Ink Studio follows a single layer.
    pub inherit_alpha: bool,
    /// With nothing below it, such a layer is painted as it is instead of not at all.
    pub shows_alone: bool,
}

impl Node {
    pub fn new(layer: AssembledLayer) -> Self {
        Self { layer, children: Vec::new(), inherit_alpha: false, shows_alone: false }
    }
}

/// Lists the layers for the document, from top to bottom.
pub fn flatten(nodes: Vec<Node>, width: u32, height: u32) -> Vec<AssembledLayer> {
    let mut out = Vec::new();
    let mut groups = 0;
    add(resolve(nodes, width, height, &mut groups), None, &mut out);
    out
}

fn add(nodes: Vec<Node>, parent: Option<&str>, out: &mut Vec<AssembledLayer>) {
    for mut node in nodes {
        node.layer.parent_id = parent.map(str::to_string);
        let id = node.layer.id.clone();
        out.push(node.layer);
        add(node.children, Some(&id), out);
    }
}

fn resolve(nodes: Vec<Node>, width: u32, height: u32, groups: &mut usize) -> Vec<Node> {
    // From bottom to top
    let mut done: Vec<Node> = Vec::new();
    for mut node in nodes.into_iter().rev() {
        node.children = resolve(node.children, width, height, groups);
        if node.inherit_alpha {
            let visible = |n: &&Node| n.layer.visible && n.layer.layer_type != "adjustment";
            if !done.iter().any(|n| visible(&n)) {
                // There is nothing to show on.
                node.layer.visible &= node.shows_alone;
            } else if !done.iter().filter(visible).any(|n| is_opaque(&n.layer, width, height)) {
                let base = done.iter().rposition(|n| !n.layer.clipped);
                let bases = done.iter().filter(|n| !n.layer.clipped && visible(n)).count();
                if bases != 1 || !base.is_some_and(|i| visible(&&done[i])) {
                    *groups += 1;
                    let mut folder = new_layer(format!("import-clip-{groups}"), "Clipping group", "folder");
                    folder.blend_mode = "normal".to_string();
                    let mut children = std::mem::take(&mut done);
                    children.reverse();
                    done.push(Node { layer: folder, children, inherit_alpha: false, shows_alone: false });
                }
                node.layer.clipped = true;
            }
        }
        done.push(node);
    }
    done.reverse();
    done
}

fn is_opaque(layer: &AssembledLayer, width: u32, height: u32) -> bool {
    let plain = layer.blend_mode == "normal" && layer.opacity > 0.999 && layer.mask.is_none() && !layer.clipped;
    if !plain || layer.layer_type == "folder" {
        return false;
    }
    if layer.solid_fill_hex.is_some() {
        return true;
    }
    let size = TILE_SIZE as u32;
    let count = width.div_ceil(size) as usize * height.div_ceil(size) as usize;
    layer.tiles.len() == count
        && layer.tiles.iter().all(|tile| {
            let w = (width - tile.tx as u32 * size).min(size) as usize;
            let h = (height - tile.ty as u32 * size).min(size) as usize;
            debug_assert_eq!(tile.rgba.len(), TILE_PIXELS * 4);
            tile.rgba.chunks_exact(TILE_SIZE * 4).take(h).all(|row| row[..w * 4].chunks_exact(4).all(|px| px[3] == 255))
        })
}

/// Sets the blend mode, and says so if Ink Studio has only a similar one.
pub fn set_blend(layer: &mut AssembledLayer, theirs: &str, mode: Blend, notes: &mut Notes) {
    let (mode, exact) = match mode {
        Blend::Exact(mode) => (mode, true),
        Blend::Near(mode) => (mode, false),
        Blend::Unknown => ("normal", false),
    };
    layer.blend_mode = mode.to_string();
    if !exact {
        notes.detail("blend-mode", Some(theirs), &layer.name);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Blend {
    Exact(&'static str),
    /// The closest one there is.
    Near(&'static str),
    Unknown,
}
