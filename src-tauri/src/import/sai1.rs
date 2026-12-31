//! PaintTool SAI 1: a small encrypted file system with a file for each layer. Its structure was
//! found out by the libsai project, https://github.com/Wunkolo/libsai (MIT license, see `KEY`).

use super::pixels::{unpack_bits, unpremultiply, TileSink};
use super::reader::Reader;
use super::tree::{self, set_blend, Blend, Node};
use super::{canvas_mask, check_canvas, damaged, document, new_layer, Imported, Notes};
use crate::doc_wire::RawMask;
use rayon::prelude::*;
use std::collections::HashMap;

const PAGE: usize = 4096;
/// Each page with a number divisible by this holds the checksums and links of the ones after it.
const SPAN: usize = PAGE / 8;
const TILE: usize = 32;
const MASK_FULL: u32 = 0x4000;
/// Layers are kept with a border of this many pixels around the canvas.
const INSET: i64 = 8;

type Page = [u32; PAGE / 4];

fn key_sum(value: u32) -> u32 {
    value.to_le_bytes().iter().fold(0, |sum, b| sum.wrapping_add(KEY[usize::from(*b)]))
}

fn checksum(page: &Page) -> u32 {
    page.iter().fold(0u32, |sum, word| sum.rotate_left(1) ^ word) | 1
}

fn load(bytes: &[u8], index: usize) -> Option<Page> {
    let data = bytes.get(index.checked_mul(PAGE)?..)?.get(..PAGE)?;
    let mut page = [0; PAGE / 4];
    for (word, b) in page.iter_mut().zip(data.chunks_exact(4)) {
        *word = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
    }
    Some(page)
}

fn load_table(bytes: &[u8], index: usize) -> Option<Page> {
    let mut page = load(bytes, index)?;
    let mut previous = index as u32;
    for word in &mut page {
        let packed = *word;
        *word = (packed ^ previous ^ key_sum(previous)).rotate_left(16);
        previous = packed;
    }
    let mut copy = page;
    copy[0] = 0;
    (checksum(&copy) == page[0]).then_some(page)
}

/// Whether this is a file of SAI 1: they have no signature, but the first page must decrypt.
pub fn is_sai(bytes: &[u8]) -> bool {
    bytes.len() >= PAGE * 3 && load_table(bytes, 0).is_some()
}

struct Entry {
    name: String,
    page: usize,
    size: usize,
}

struct Files<'a> {
    bytes: &'a [u8],
    tables: Vec<Option<Page>>,
}

impl<'a> Files<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        let tables = (0..bytes.len().div_ceil(PAGE)).step_by(SPAN);
        Self { bytes, tables: tables.map(|index| load_table(bytes, index)).collect() }
    }

    /// The bytes of a page and the number of the one after it.
    fn page(&self, index: usize) -> Result<(Vec<u8>, usize), String> {
        let table = self.tables.get(index / SPAN).and_then(Option::as_ref).ok_or_else(damaged)?;
        let (sum, next) = (table[index % SPAN * 2], table[index % SPAN * 2 + 1]);
        let mut page = load(self.bytes, index).filter(|_| sum != 0 && index % SPAN != 0).ok_or_else(damaged)?;
        let mut previous = sum;
        for word in &mut page {
            let packed = *word;
            *word = packed.wrapping_sub(previous ^ key_sum(previous));
            previous = packed;
        }
        if checksum(&page) != sum {
            return Err(damaged());
        }
        Ok((page.iter().flat_map(|w| w.to_le_bytes()).collect(), next as usize))
    }

    fn read(&self, entry: &Entry) -> Result<Vec<u8>, String> {
        if entry.size > self.bytes.len() {
            return Err(damaged());
        }
        let mut out = Vec::with_capacity(entry.size + PAGE);
        let mut index = entry.page;
        while out.len() < entry.size {
            let (page, next) = self.page(index)?;
            out.extend(page);
            index = next;
        }
        out.truncate(entry.size);
        Ok(out)
    }

    fn folder(&self, mut index: usize) -> Result<Vec<Entry>, String> {
        let mut entries = Vec::new();
        for _ in 0..self.bytes.len() / PAGE {
            let (page, next) = self.page(index)?;
            for entry in page.chunks_exact(64) {
                let number = |at: usize| u32::from_le_bytes([entry[at], entry[at + 1], entry[at + 2], entry[at + 3]]);
                if number(0) == 0 {
                    return Ok(entries);
                }
                let name = entry[4..36].split(|b| *b == 0).next().unwrap_or_default();
                let name = String::from_utf8_lossy(name).into_owned();
                entries.push(Entry { name, page: number(40) as usize, size: number(44) as usize });
            }
            if next == 0 {
                break;
            }
            index = next;
        }
        Ok(entries)
    }
}

#[derive(Default)]
struct Header {
    kind: u32,
    id: u32,
    x: i64,
    y: i64,
    width: usize,
    height: usize,
    opacity: u8,
    visible: bool,
    lock_alpha: bool,
    clipped: bool,
    blend: [u8; 4],
    name: String,
    folder: u32,
    owner: u32,
    effects: bool,
}

/// The tags are written from the last letter to the first.
fn tag(r: &mut Reader) -> Result<[u8; 4], String> {
    r.u32_le().map(u32::to_be_bytes)
}

fn read_header(r: &mut Reader) -> Result<Header, String> {
    let mut h = Header { kind: r.u32_le()?, id: r.u32_le()?, ..Default::default() };
    (h.x, h.y) = (r.i32_le()?.into(), r.i32_le()?.into());
    (h.width, h.height) = (r.u32_le()? as usize, r.u32_le()? as usize);
    r.take(4)?;
    h.opacity = r.u8_be()?;
    h.visible = r.u8_be()? != 0;
    h.lock_alpha = r.u8_be()? != 0;
    h.clipped = r.u8_be()? != 0;
    r.take(1)?;
    h.blend = tag(r)?;
    loop {
        let name = tag(r)?;
        if name == [0; 4] {
            return Ok(h);
        }
        let len = r.u32_le()? as usize;
        let data = r.take(len)?;
        let number = || data.get(..4).map_or(0, |b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
        match &name {
            b"name" => h.name = text(data.split(|b| *b == 0).next().unwrap_or_default()),
            b"pfid" => h.folder = number(),
            b"plid" => h.owner = number(),
            b"peff" => h.effects |= data.first().is_some_and(|on| *on != 0),
            b"texn" => h.effects |= data.first().is_some_and(|b| *b != 0),
            _ => {}
        }
    }
}

/// Names are in the encoding of the Windows they were typed in, which the file doesn't tell.
fn text(bytes: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }
    let (japanese, _, wrong) = encoding_rs::SHIFT_JIS.decode(bytes);
    let half_width = |c: char| ('\u{ff61}'..='\u{ff9f}').contains(&c);
    if !wrong && !japanese.chars().any(half_width) {
        return japanese.into_owned();
    }
    let high = bytes.iter().filter(|b| **b >= 0x80);
    let cyrillic = high.clone().all(|b| *b >= 0xc0 || matches!(b, 0xa8 | 0xb8)) && high.count() > 1;
    let encoding = if cyrillic { encoding_rs::WINDOWS_1251 } else { encoding_rs::WINDOWS_1252 };
    encoding.decode(bytes).0.into_owned()
}

pub fn parse(bytes: &[u8]) -> Result<Imported, String> {
    let files = Files::new(bytes);
    let root = files.folder(2)?;
    let find = |entries: &[Entry], name: &str| entries.iter().position(|e| e.name == name);
    let entry = |name: &str| find(&root, name).map(|i| &root[i]);

    let canvas = files.read(entry("canvas").ok_or_else(damaged)?)?;
    let mut r = Reader::at(&canvas, 4)?;
    let (width, height) = (r.u32_le()?, r.u32_le()?);
    check_canvas(width, height)?;
    let mut dpi = 72.0;
    while r.left() >= 8 {
        let name = tag(&mut r)?;
        if name == [0; 4] {
            break;
        }
        let len = r.u32_le()? as usize;
        let data = r.take(len)?;
        if &name == b"reso" && len >= 4 {
            let mut data = Reader::new(data);
            dpi = f64::from(data.u32_le()?) / 65536.0;
            // 1: of a centimeter
            if data.left() >= 4 && [data.u16_le()?, data.u16_le()?][1] == 1 {
                dpi *= 2.54;
            }
        }
    }

    let mut notes = Notes::default();
    let list = |name: &str| -> Result<Vec<String>, String> {
        let Some(entry) = entry(name) else { return Ok(Vec::new()) };
        let table = files.read(entry)?;
        let mut r = Reader::new(&table);
        let count = r.u32_le()?;
        (0..count).map(|_| Ok(format!("{:08x}", (r.u32_le()?, r.take(4)?).0))).collect()
    };
    let folder = |name: &str| entry(name).map_or(Ok(Vec::new()), |e| files.folder(e.page));

    let mut masks: HashMap<u32, RawMask> = HashMap::new();
    let mask_files = folder("sublayers")?;
    for name in list("subtbl")? {
        let mask = find(&mask_files, &name).ok_or_else(damaged).and_then(|i| {
            let data = files.read(&mask_files[i])?;
            let mut r = Reader::new(&data);
            let header = read_header(&mut r)?;
            let gray = read_mask(&mut r, &header, width, height)?;
            let mut mask = canvas_mask(width, height, gray, 0);
            mask.enabled = header.visible;
            Ok((header.owner, mask))
        });
        match mask {
            Ok((owner, mask)) => {
                masks.insert(owner, mask);
            }
            Err(_) => notes.file("unreadable-mask"),
        }
    }

    // From bottom to top, a folder after what is in it.
    let layer_files = folder("layers")?;
    let mut list = list("laytbl")?;
    list.reverse();
    let read = |name: &String| -> Result<(Header, Vec<crate::doc_wire::RawTile>, bool), String> {
        let data = files.read(&layer_files[find(&layer_files, name).ok_or_else(damaged)?])?;
        let mut r = Reader::new(&data);
        let header = read_header(&mut r)?;
        let pixels = if header.kind == 3 { read_pixels(&mut r, &header, width, height) } else { Ok(Vec::new()) };
        let failed = pixels.is_err();
        Ok((header, pixels.unwrap_or_default(), failed))
    };
    let layers: Vec<_> = list.par_iter().map(read).collect();
    let mut nodes = Vec::new();
    for layer in layers {
        let Ok((header, tiles, failed)) = layer else {
            notes.file("damaged-part");
            continue;
        };
        let is_folder = header.kind == 8;
        let mut layer = new_layer(format!("sai-{}", header.id), &header.name, if is_folder { "folder" } else { "raster" });
        layer.tiles = tiles;
        layer.visible = header.visible;
        layer.opacity = f32::from(header.opacity.min(100)) / 100.0;
        layer.alpha_locked = header.lock_alpha && !is_folder;
        layer.clipped = header.clipped;
        layer.mask = masks.remove(&header.id);
        let blend = match &header.blend {
            b"pass" => Blend::Exact("pass-through"),
            b"norm" => Blend::Exact("normal"),
            b"mul " => Blend::Exact("multiply"),
            b"scrn" => Blend::Exact("screen"),
            b"over" => Blend::Exact("overlay"),
            b"add " => Blend::Exact("add-glow"),
            b"sub " => Blend::Exact("linear-burn"),
            b"adsb" => Blend::Near("linear-light"),
            _ => Blend::Unknown,
        };
        let title = match &header.blend {
            b"add " => "Luminosity",
            b"sub " => "Shade",
            b"adsb" => "Lumi & Shade",
            b"cbin" => "Binary Color",
            _ => "?",
        };
        set_blend(&mut layer, title, blend, &mut notes);
        if failed {
            notes.layer("unreadable-layer", &layer.name);
        }
        if header.kind == 5 {
            notes.layer("linework-missing", &layer.name);
        } else if !matches!(header.kind, 3 | 8) {
            notes.layer("unreadable-layer", &layer.name);
        }
        if header.effects {
            notes.layer("layer-effects", &layer.name);
        }
        nodes.push((header.id, header.folder, Node::new(layer)));
    }
    let nodes = nest(nodes, 0, &mut 0);
    Ok(Imported::still(document(width, height, dpi, tree::flatten(nodes, width, height)), notes))
}

/// Takes the layers of a folder from the list.
fn nest(mut list: Vec<(u32, u32, Node)>, folder: u32, depth: &mut usize) -> Vec<Node> {
    let known: Vec<u32> = list.iter().map(|(id, ..)| *id).collect();
    if *depth == 0 {
        for (id, parent, _) in &mut list {
            // The folder is gone, or the layer is in itself.
            if !known.contains(parent) || parent == id {
                *parent = 0;
            }
        }
    }
    let (inside, rest): (Vec<_>, Vec<_>) = list.into_iter().partition(|(_, parent, _)| *parent == folder);
    let mut rest = rest;
    let mut nodes = Vec::new();
    for (id, _, mut node) in inside {
        if node.layer.layer_type == "folder" && *depth < 100 {
            let mut below = vec![id];
            let mut taken = Vec::new();
            // Everything in this folder and the ones in it
            while let Some(at) = rest.iter().position(|(_, parent, _)| below.contains(parent)) {
                below.push(rest[at].0);
                taken.push(rest.remove(at));
            }
            // Taking them one by one keeps their order only within a folder.
            taken.sort_by_key(|(id, ..)| known.iter().position(|k| k == id));
            *depth += 1;
            node.children = nest(taken, id, depth);
            *depth -= 1;
        }
        nodes.push(node);
    }
    nodes
}

/// Reads the tiles that are there: their places and `keep` unpacked streams of `streams`.
fn read_tiles(
    r: &mut Reader,
    header: &Header,
    streams: usize,
    keep: usize,
    mut put: impl FnMut(i64, i64, &[Vec<u8>]),
) -> Result<(), String> {
    let (across, down) = (header.width / TILE, header.height / TILE);
    let map = r.take(across.checked_mul(down).ok_or_else(damaged)?)?;
    for (index, used) in map.iter().enumerate() {
        if *used == 0 {
            continue;
        }
        let mut planes = Vec::with_capacity(keep);
        for stream in 0..streams {
            let len = usize::from(r.u16_le()?);
            let data = r.take(len)?;
            if stream < keep {
                planes.push(unpack_bits(data, TILE * TILE)?);
            }
        }
        let x = (index % across * TILE) as i64 + header.x - INSET;
        let y = (index / across * TILE) as i64 + header.y - INSET;
        put(x, y, &planes);
    }
    Ok(())
}

fn read_pixels(r: &mut Reader, header: &Header, width: u32, height: u32) -> Result<Vec<crate::doc_wire::RawTile>, String> {
    let mut sink = TileSink::new(width, height);
    read_tiles(r, header, 8, 4, |x, y, planes| {
        let mut rgba: Vec<u8> =
            (0..TILE * TILE).flat_map(|i| [planes[2][i], planes[1][i], planes[0][i], planes[3][i]]).collect();
        unpremultiply(&mut rgba);
        sink.put(x, y, TILE, TILE, &rgba);
    })?;
    Ok(sink.finish())
}

fn read_mask(r: &mut Reader, header: &Header, width: u32, height: u32) -> Result<Vec<u8>, String> {
    let mut gray = vec![0; width as usize * height as usize];
    read_tiles(r, header, 2, 2, |x, y, planes| {
        for i in 0..TILE * TILE {
            let (x, y) = (x + (i % TILE) as i64, y + (i / TILE) as i64);
            if (0..i64::from(width)).contains(&x) && (0..i64::from(height)).contains(&y) {
                let value = u32::from(planes[0][i]) | u32::from(planes[1][i]) << 8;
                gray[y as usize * width as usize + x as usize] = ((value.min(MASK_FULL) * 255 + MASK_FULL / 2) / MASK_FULL) as u8;
            }
        }
    })?;
    Ok(gray)
}

/// The key that every file of SAI 1 is encrypted with, from libsai:
///
/// Copyright (c) 2017-2023 Wunkolo
///
/// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
/// associated documentation files (the "Software"), to deal in the Software without restriction,
/// including without limitation the rights to use, copy, modify, merge, publish, distribute,
/// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
/// furnished to do so, subject to the following conditions:
///
/// The above copyright notice and this permission notice shall be included in all copies or
/// substantial portions of the Software.
///
/// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
/// NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
/// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
/// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
/// OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
#[rustfmt::skip]
static KEY: [u32; 256] = [
    0x9913_D29E, 0x83F5_8D3D, 0xD0BE_1526, 0x8644_2EB7, 0x7EC6_9BFB, 0x89D7_5F64, 0xFB51_B239, 0xFF09_7C56,
    0xA206_EF1E, 0x973D_668D, 0xC383_770D, 0x1CB4_CCEB, 0x36F7_108B, 0x4033_6BCD, 0x84D1_23BD, 0xAFEF_5DF3,
    0x9032_6747, 0xCBFF_A8DD, 0x25B9_4703, 0xD7C5_A4BA, 0xE40A_17A0, 0xEADA_E6F2, 0x6B73_8250, 0x76EC_F24A,
    0x6F27_46CC, 0x9BF9_5E24, 0x1ECA_68C5, 0xE71C_5929, 0x7817_E56C, 0x2F99_C471, 0x395A_32B9, 0x6143_8343,
    0x5E3E_4F88, 0x80A9_332C, 0x1879_C69F, 0x7A03_D354, 0x12E8_9720, 0xF980_448E, 0x0364_3576, 0x963C_1D7B,
    0xBBED_01D6, 0xC512_A6B1, 0x51CB_492B, 0x44BA_DEC9, 0xB2D5_4BC1, 0x4E7C_2893, 0x1531_C9A3, 0x43A3_2CA5,
    0x55B2_5A87, 0x70D9_FA79, 0xEF5B_4AE3, 0x8AE7_F495, 0x923A_8505, 0x1D92_650C, 0xC94A_9A5C, 0x27D4_BB14,
    0x1372_A9F7, 0x0C19_A7FE, 0x64FA_1A53, 0xF1A2_EB6D, 0x9FEB_910F, 0x4CE1_0C4E, 0x2082_5601, 0x7DFC_98C4,
    0xA046_C808, 0x8E90_E7BE, 0x601D_E357, 0xF360_F37C, 0x00CD_6F77, 0xCC6A_B9D4, 0x24CC_4E78, 0xAB1E_0BFC,
    0x6A8B_C585, 0xFD70_ABF0, 0xD4A7_5261, 0x1ABF_5834, 0x45DC_FE17, 0x5F67_E136, 0x948F_D915, 0x65AD_9EF5,
    0x81AB_20E9, 0xD36E_AF42, 0x0F7F_45C7, 0x1BAE_72D9, 0xBE11_6AC6, 0xDF58_B4D5, 0x3F0B_960E, 0xC261_3F98,
    0xB065_F8B0, 0x6259_F975, 0xC49A_EE84, 0x2971_8963, 0x0B6D_991D, 0x09CF_7A37, 0x692A_6DF8, 0x67B6_8B02,
    0x2E10_DBC2, 0x6C34_E93C, 0xA84B_50A1, 0xAC6F_C0BB, 0x5CA6_184C, 0x34E4_6183, 0x42B3_79A9, 0x7988_3AB6,
    0x0875_0921, 0x35AF_2B19, 0xF7AA_886A, 0x49F2_81D3, 0xA176_8059, 0x1456_8CFD, 0x8B36_25F6, 0x3E1B_2D9D,
    0xF60E_14CE, 0x1157_270A, 0xDB5C_7EB3, 0x738A_0AFA, 0x19C2_48E5, 0x590C_BD62, 0x7B37_C312, 0xFC00_B148,
    0xD808_CF07, 0xD6BD_1C82, 0xBD50_F1D8, 0x91DE_A3B8, 0xFA86_B340, 0xF5DF_2A80, 0x9A7B_EA6E, 0x1720_B8F1,
    0xED94_A56B, 0xBF02_BE28, 0x0D41_9FA8, 0x073B_4DBC, 0x829E_3144, 0x029F_43E1, 0x71E6_D51F, 0xA938_1F09,
    0x5830_75E0, 0xE398_D789, 0xF0E3_1106, 0x7507_3EB5, 0x5704_863E, 0x6EF1_043B, 0xBC40_7F33, 0x8DBC_FB25,
    0x886C_8F22, 0x5AF4_DD7A, 0x2CEA_CA35, 0x8FC9_69DC, 0x9DB8_D6B4, 0xC65E_DC2F, 0xE60F_9316, 0x0A84_519A,
    0x3A29_4011, 0xDCF3_063F, 0x4162_1623, 0x228C_B75B, 0x28E9_D166, 0xAE63_1B7F, 0x06D8_C267, 0xDA69_3C94,
    0x54A5_E860, 0x7C21_70F4, 0xF2E2_94CB, 0x5B77_A0F9, 0xB915_22A6, 0xEC54_9500, 0x10DD_78A7, 0x3823_E458,
    0x77D3_635A, 0x018E_3069, 0xE039_D055, 0xD5C3_41BF, 0x9C24_00EA, 0x85C0_A1D1, 0x6605_9C86, 0x0416_FF1A,
    0xE27E_05C8, 0xB19C_4C2D, 0xFE4D_F58F, 0xD2F0_CE2A, 0x32E0_13C0, 0xEED6_37D7, 0xE9FE_C1E8, 0xA489_0DCA,
    0xF418_0313, 0x7291_738C, 0xE1B0_53A2, 0x9801_267E, 0x2DA1_5BDB, 0xADC4_DA4F, 0xCF95_D474, 0xC026_5781,
    0x1F22_6CED, 0xA747_2952, 0x3C5F_0273, 0xC152_BA68, 0xDD66_F09B, 0x93C7_EDCF, 0x4F14_7404, 0x3193_425D,
    0x26B5_768A, 0x0E68_3B2E, 0x952F_DF30, 0x2A6B_AE46, 0xA355_9270, 0xB781_D897, 0xEB4E_CB51, 0xDE49_394D,
    0x483F_629C, 0x2153_845E, 0xB40D_64E2, 0x47DB_0ED0, 0x302D_8E4B, 0x4BF8_125F, 0x2BD2_B0AC, 0x3DC8_36EC,
    0xC787_1965, 0xB64C_5CDE, 0x9EA8_BC27, 0xD185_3490, 0x3B42_EC6F, 0x63A4_FD91, 0xAA28_9D18, 0x4D2B_1E49,
    0xB8A0_60AD, 0xB5F6_C799, 0x6D1F_7D1C, 0xBA8D_AAE6, 0xE51A_0FC3, 0xD948_90E7, 0x167D_F6D2, 0x879B_CD41,
    0x5096_AC1B, 0x05AC_B5DA, 0x375D_24EE, 0x7F2E_B6AA, 0xA535_F738, 0xCAD0_AD10, 0xF845_6E3A, 0x23FD_5492,
    0xB374_5532, 0x53C1_A272, 0x469D_FCDF, 0xE897_BF7D, 0xA6BB_E2AE, 0x68CE_38AF, 0x5D78_3D0B, 0x524F_21E4,
    0x4A25_7B31, 0xCE7A_07B2, 0x562C_E045, 0x33B7_08A4, 0x8CEE_8AEF, 0xC8FB_71FF, 0x74E5_2FAB, 0xCDB1_8796,
];
