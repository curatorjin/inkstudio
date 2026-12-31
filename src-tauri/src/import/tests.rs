use super::*;

/// Files in a zip without packing
fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
    let (mut out, mut list) = (Vec::new(), Vec::new());
    for (name, data) in files {
        let mut common = vec![0u8; 12];
        common.extend((data.len() as u32).to_le_bytes());
        common.extend((data.len() as u32).to_le_bytes());
        common.extend((name.len() as u16).to_le_bytes());
        common.extend([0, 0]);
        list.extend(b"PK\x01\x02\x14\0\x14\0");
        list.extend(&common);
        list.extend([0; 10]);
        list.extend((out.len() as u32).to_le_bytes());
        list.extend(name.as_bytes());
        out.extend(b"PK\x03\x04\x14\0");
        out.extend(&common);
        out.extend(name.as_bytes());
        out.extend(*data);
    }
    let start = out.len() as u32;
    out.extend(&list);
    out.extend(b"PK\x05\x06\0\0\0\0");
    out.extend([files.len() as u16; 2].iter().flat_map(|n| n.to_le_bytes()));
    out.extend((list.len() as u32).to_le_bytes());
    out.extend(start.to_le_bytes());
    out.extend([0, 0]);
    out
}

fn png(width: u32, height: u32, color: [u8; 4]) -> Vec<u8> {
    let pixels = color.repeat((width * height) as usize);
    ink_engine::io::encode_rgba8_to_png(width, height, &pixels).unwrap()
}

fn ora(stack: &str, files: &[(&str, &[u8])]) -> Vec<u8> {
    let xml = format!(r#"<?xml version="1.0"?><image w="8" h="4">{stack}</image>"#);
    let mut all: Vec<(&str, &[u8])> = vec![("mimetype", b"image/openraster"), ("stack.xml", xml.as_bytes())];
    all.extend(files);
    zip_of(&all)
}

fn draw(name: &str, bytes: &[u8]) -> (u32, u32, Vec<u8>) {
    flat_picture(name, bytes).expect("the format is known").unwrap()
}

#[test]
fn openraster_keeps_order_opacity_and_blending() {
    let (red, gray) = (png(8, 4, [255, 0, 0, 255]), png(4, 4, [128, 128, 128, 255]));
    let bytes = ora(
        r#"<stack>
            <layer name="Shade" src="data/a.png" x="4" composite-op="svg:multiply"/>
            <layer name="Off" src="data/a.png" visibility="hidden"/>
            <stack name="Group" opacity="0.5"><layer name="Paint" src="data/b.png"/></stack>
        </stack>"#,
        &[("data/a.png", &gray), ("data/b.png", &red)],
    );
    let imported = parse(detect("x.ora", &bytes).unwrap(), &bytes).unwrap();
    assert!(imported.notes.is_empty(), "{:?}", imported.notes);
    let by = |name: &str| imported.doc.layers.iter().find(|l| l.name == name).unwrap();
    assert_eq!(by("Shade").blend_mode, "multiply");
    assert!(!by("Off").visible);
    assert_eq!(by("Paint").parent_id.as_ref(), Some(&by("Group").id));

    let (w, h, px) = draw("x.ora", &bytes);
    assert_eq!((w, h), (8, 4));
    assert_eq!(px[..3], [255, 0, 0]);
    assert!((126..=129).contains(&px[3]), "{}", px[3]);
    assert!(px[7 * 4] < 220 && px[7 * 4 + 3] == 255, "{:?}", &px[28..32]);
}

#[test]
fn losses_are_reported_by_layer() {
    let dot = png(20, 4, [0, 0, 0, 255]);
    let bytes = ora(
        r#"<stack><layer name="Odd" src="a.png" composite-op="svg:dst-atop"/><layer name="Gone" src="b.png"/></stack>"#,
        &[("a.png", &dot)],
    );
    let notes = parse(Format::Ora, &bytes).unwrap().notes;
    let of = |code: &str| notes.iter().find(|n| n.code == code).map(|n| n.layers.clone());
    assert_eq!(of("cropped"), Some(vec!["Odd".to_string()]));
    assert_eq!(of("blend-mode"), Some(vec!["Odd".to_string()]));
    assert_eq!(of("unreadable-layer"), Some(vec!["Gone".to_string()]));
}

/// The oldest kind of GIMP file, with one layer and its pixels as they are
fn xcf() -> Vec<u8> {
    let mut out = b"gimp xcf file\0".to_vec();
    let mut put = |values: &[u32]| values.iter().for_each(|v| out.extend(v.to_be_bytes()));
    put(&[2, 1, 0]); // Size and kind of colors
    put(&[0, 0]); // No properties
    put(&[46, 0, 0]); // The layer, no channels
    put(&[2, 1, 1, 4]);
    out.extend(b"Ink\0");
    let mut put = |values: &[u32]| values.iter().for_each(|v| out.extend(v.to_be_bytes()));
    put(&[0, 0]);
    put(&[82, 0]); // Pixels, no mask
    put(&[2, 1, 4, 102, 0]);
    put(&[2, 1, 118, 0]);
    out.extend([10, 20, 30, 255, 40, 50, 60, 128]);
    out
}

#[test]
fn gimp_pixels_arrive_unchanged() {
    let bytes = xcf();
    assert_eq!(detect("whatever.bin", &bytes), Some(Format::Xcf));
    assert_eq!(draw("a.xcf", &bytes), (2, 1, vec![10, 20, 30, 255, 40, 50, 60, 128]));
}

#[test]
fn tiff_pictures_are_turned_upright() {
    use ::tiff::encoder::{colortype::RGB8, TiffEncoder};
    use ::tiff::tags::Tag;
    let mut file = std::io::Cursor::new(Vec::new());
    let mut encoder = TiffEncoder::new(&mut file).unwrap();
    let mut image = encoder.new_image::<RGB8>(2, 1).unwrap();
    image.encoder().write_tag(Tag::Orientation, 6u16).unwrap();
    image.write_data(&[255, 0, 0, 0, 0, 255]).unwrap();
    let bytes = file.into_inner();
    assert_eq!(draw("scan.tif", &bytes), (1, 2, vec![255, 0, 0, 255, 0, 0, 255, 255]));
    assert_eq!(detect("photo.nef", &bytes), None);
}

#[test]
fn files_that_do_not_open_say_why() {
    let why = |name: &str, bytes: &[u8]| {
        assert_eq!(detect(name, bytes), None, "{name}");
        refusal(name, bytes).unwrap()
    };
    assert_eq!(why("a.kra", b""), "The file is empty.");
    assert!(why("a.sai", b"version https://git-lfs.github.com/spec/v1").contains("Git LFS"));
    assert!(why("a.sai2", b"something else").contains("not a real .sai2 file"));
    assert!(why("notes.docx2", b"something else").contains("does not support this type"));
}

#[test]
fn damaged_files_never_panic() {
    let gray = png(4, 4, [128, 128, 128, 255]);
    let files = [ora(r#"<stack><layer name="a" src="a.png"/></stack>"#, &[("a.png", &gray)]), xcf()];
    for bytes in &files {
        for cut in 0..bytes.len() {
            let mut broken = bytes.clone();
            broken[cut] ^= 0xff;
            for part in [&bytes[..cut], &broken[..]] {
                if let Some(format) = detect("a.bin", part) {
                    let _ = parse(format, part);
                }
            }
        }
    }
    for format in [Format::Procreate, Format::Kra, Format::Sai1, Format::Sai2, Format::Tiff, Format::Heif] {
        assert!(parse(format, b"SAI-CANVAS nothing here").is_err(), "{format:?}");
    }
}
