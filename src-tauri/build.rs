use std::path::{Path, PathBuf};

/// Shader compiler the engine loads from next to `ink-studio.exe` (see `GpuRenderer::bundled_dxc_path`).
const DXC_FILE: &str = "dxcompiler.dll";

/// First DXC that always validates shaders itself. Older ones need `dxil.dll`, which is not open
/// source and must not be shipped.
const MIN_DXC_VERSION: (u16, u16, u16) = (1, 8, 2505);

fn main() {
    stage_dxc();
    tauri_build::build()
}

/// Copies the open-source DXC shader compiler (`dxcompiler.dll`, `MIN_DXC_VERSION` or newer)
/// into `src-tauri/dxc/`, which `tauri.conf.json` bundles next to the executable (and which
/// `tauri dev` copies into `target/<profile>/`). Source: `INK_DXC_DIR` if set, else the newest
/// Windows SDK `Redist\D3D\<arch>` folder. Without them the engine falls back to FXC, which works
/// but compiles shaders several times slower.
fn stage_dxc() {
    println!("cargo:rerun-if-env-changed=INK_DXC_DIR");
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let dest_dir = manifest_dir.join("dxc");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("x86_64") => "x64",
        Ok("aarch64") => "arm64",
        Ok("x86") => "x86",
        _ => return,
    };

    let source = std::env::var_os("INK_DXC_DIR")
        .map(PathBuf::from)
        .or_else(|| find_sdk_redist(arch))
        .map(|dir| dir.join(DXC_FILE))
        .filter(|file| dxc_version(file).is_some_and(|v| v >= MIN_DXC_VERSION));

    let Some(source) = source else {
        if !dxc_version(&dest_dir.join(DXC_FILE)).is_some_and(|v| v >= MIN_DXC_VERSION) {
            panic!(
                "DXC shader compiler v1.8.2505 or newer not found. Set INK_DXC_DIR to the \
                 bin\\{arch} folder of a release from \
                 https://github.com/microsoft/DirectXShaderCompiler/releases, or install a \
                 Windows SDK that ships it in Redist\\D3D\\{arch}."
            );
        }
        return;
    };

    std::fs::create_dir_all(&dest_dir).expect("create src-tauri/dxc");
    let dest = dest_dir.join(DXC_FILE);
    println!("cargo:rerun-if-changed={}", source.display());
    if !up_to_date(&source, &dest) {
        std::fs::copy(&source, &dest)
            .unwrap_or_else(|e| panic!("copy {} -> {}: {e}", source.display(), dest.display()));
    }
}

/// File version of a DLL, read from the `VS_FIXEDFILEINFO` block of its version resource.
fn dxc_version(dll: &Path) -> Option<(u16, u16, u16)> {
    const SIGNATURE: [u8; 8] = [0xBD, 0x04, 0xEF, 0xFE, 0x00, 0x00, 0x01, 0x00];
    let bytes = std::fs::read(dll).ok()?;
    let start = bytes.windows(SIGNATURE.len()).rposition(|w| w == SIGNATURE)?;
    let word = |offset: usize| {
        let at = start + offset;
        Some(u16::from_le_bytes([*bytes.get(at)?, *bytes.get(at + 1)?]))
    };
    // dwFileVersionMS is at 8 and dwFileVersionLS at 12, each with its low word first. Microsoft
    // leaves the product version of DXC at zero.
    Some((word(10)?, word(8)?, word(14)?))
}

/// Newest `Windows Kits\10\Redist\D3D\<arch>` (SDK 10.0.26100+ ships DXC 1.8.2502 there), else
/// the newest versioned `bin\<ver>\<arch>` folder that has it.
fn find_sdk_redist(arch: &str) -> Option<PathBuf> {
    let kits = std::env::var_os("WindowsSdkDir")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("ProgramFiles(x86)")
                .map(|p| PathBuf::from(p).join("Windows Kits").join("10"))
        })?;
    let redist = kits.join("Redist").join("D3D").join(arch);
    if redist.join(DXC_FILE).is_file() {
        return Some(redist);
    }
    let mut versions: Vec<PathBuf> = std::fs::read_dir(kits.join("bin"))
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path().join(arch)))
        .filter(|dir| dir.join(DXC_FILE).is_file())
        .collect();
    versions.sort();
    versions.pop()
}

/// `true` when `copy` already matches `source` (same size, not older).
fn up_to_date(source: &Path, copy: &Path) -> bool {
    match (std::fs::metadata(source), std::fs::metadata(copy)) {
        (Ok(a), Ok(b)) => a.len() == b.len() && a.modified().ok() <= b.modified().ok(),
        _ => false,
    }
}
