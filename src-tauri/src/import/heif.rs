//! HEIC photos of phones and AVIF pictures.

use super::pixels::TileSink;
use super::{check_canvas, damaged, document, new_layer, paper_layer, timeline, Imported, Notes};
use heifer::Options;

/// Longer sequences are videos, which would fill the memory.
const MAX_FRAMES: usize = 600;

pub fn is_heif(bytes: &[u8]) -> bool {
    let brands = || {
        let len = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?) as usize;
        bytes.get(8..len.min(256)).filter(|_| &bytes[4..8] == b"ftyp")
    };
    brands().is_some_and(|brands| {
        brands.chunks_exact(4).any(|b| {
            matches!(b, b"heic" | b"heix" | b"heim" | b"heis" | b"hevc" | b"hevx" | b"mif1" | b"mif2" | b"msf1" | b"avif" | b"avis")
        })
    })
}

pub fn parse(bytes: &[u8]) -> Result<Imported, String> {
    let options = Options::default();
    let failed = |e: heifer::Error| match e {
        heifer::Error::Unsupported(what) => format!("This kind of photo is not supported: {what}"),
        _ => damaged(),
    };
    let info = heifer::read_info(bytes).map_err(failed)?;
    check_canvas(info.width, info.height)?;
    let mut notes = Notes::default();
    let sequence = heifer::read_sequence(bytes).ok().flatten().filter(|s| s.frames.len() > 1);
    if let Some(sequence) = sequence.filter(|_| info.has_sequence) {
        let count = sequence.frames.len().min(MAX_FRAMES);
        if count < sequence.frames.len() {
            notes.file("frames-left-out");
        }
        let shortest = sequence.frames.iter().map(|f| f.duration).filter(|d| *d > 0.001).fold(1.0, f64::min);
        let fps = (1.0 / shortest).clamp(1.0, 60.0).round();
        let (mut layers, mut cels, mut time) = (Vec::new(), Vec::new(), 0.0);
        let (mut width, mut height) = (0, 0);
        for (index, frame) in heifer::decode_sequence_with_options(bytes, &options).map_err(failed)?.take(count).enumerate() {
            let image = frame.map_err(failed)?;
            (width, height) = (width.max(image.width), height.max(image.height));
            check_canvas(width, height)?;
            let mut layer = new_layer(format!("heif-{index}"), &format!("Frame {}", index + 1), "raster");
            let mut sink = TileSink::new(width, height);
            sink.put(0, 0, image.width as usize, image.height as usize, &image.to_rgba8());
            layer.tiles = sink.finish();
            cels.push(((time * fps).round() as usize, layer.id.clone()));
            layers.push(layer);
            time += sequence.frames[index].duration;
        }
        layers.reverse();
        let total = (time * fps).round() as usize;
        let timeline = timeline(fps, total.max(cels.len()), vec![(None, cels)]);
        return Ok(Imported { doc: document(width, height, 300.0, layers), notes: notes.into_vec(), timeline });
    }
    let image = heifer::decode_srgb_rgba8(bytes, &options).map_err(failed)?;
    let (width, height) = (image.width, image.height);
    check_canvas(width, height)?;
    let mut layer = new_layer(super::PICTURE_ID.to_string(), "Image", "raster");
    let mut sink = TileSink::new(width, height);
    sink.put(0, 0, width as usize, height as usize, &image.data);
    layer.tiles = sink.finish();
    if extra_images(bytes) {
        notes.file("other-images");
    }
    Ok(Imported::still(document(width, height, 300.0, vec![layer, paper_layer([255; 3], true)]), notes))
}

/// Whether the file holds more photos than the main one, such as a burst.
fn extra_images(bytes: &[u8]) -> bool {
    // Decoding is the only way to tell them from thumbnails and depth maps.
    bytes.len() < 64 << 20 && heifer::decode_all_srgb_rgba8(bytes, &Options::default()).is_ok_and(|all| all.len() > 1)
}
