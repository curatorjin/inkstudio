//! Shows how the documents of other programs are read: `import_inspect [--out folder] files…`
//! writes the picture that Ink Studio makes of each file as raw RGBA next to its layers.

use tauri_app_lib::import_check;

fn main() {
    let mut out = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--out" {
            out = args.next();
            continue;
        }
        let started = std::time::Instant::now();
        let bytes = std::fs::read(&arg).expect("file");
        match import_check(&arg, &bytes) {
            Ok((width, height, rgba, report)) => {
                println!("== {arg} {width}x{height} {:.1?}\n{report}", started.elapsed());
                if let Some(folder) = &out {
                    let stem = std::path::Path::new(&arg).file_stem().unwrap_or_default().to_string_lossy();
                    let mut data = [width.to_le_bytes(), height.to_le_bytes()].concat();
                    data.extend(rgba);
                    std::fs::write(format!("{folder}/{stem}.rgba"), data).expect("write");
                }
            }
            Err(error) => println!("== {arg}: {error}"),
        }
    }
}
