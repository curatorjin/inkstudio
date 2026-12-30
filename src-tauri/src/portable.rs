//! Portable mode (Windows): with `portable.txt` next to the executable, everything the app keeps
//! between launches lives in `data` in the same folder instead of `%LOCALAPPDATA%`.
//!
//! The portable ZIP ships the marker; installed copies never have it. Scratch tiles and the undo
//! cache stay in the system temp folder: they are disposable, and a USB stick would slow them down.
#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

use std::io;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const MARKER_FILE: &str = "portable.txt";
const DATA_DIR: &str = "data";
/// The copy from `%LOCALAPPDATA%` is built here and renamed, so `data` is never half filled.
const PARTIAL_DIR: &str = "data.partial";
const APP_DIR: &str = "com.inkstudio.app";
const WEBVIEW_DIR: &str = "EBWebView";

/// Folders of `%LOCALAPPDATA%` and their place in `data`.
const MOVED_DIRS: [(&str, &str); 4] = [
    (APP_DIR, ""),
    ("inkstudio_recovery", "inkstudio_recovery"),
    ("inkstudio_timelapse", "inkstudio_timelapse"),
    ("InkStudio\\bin", "bin"),
];

/// Parts of the WebView2 profile that it rebuilds or downloads again by itself.
const WEBVIEW_CACHES: [&str; 14] = [
    "BrowserMetrics",
    "Cache",
    "Code Cache",
    "component_crx_cache",
    "Crashpad",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "GPUCache",
    "GraphiteDawnCache",
    "GrShaderCache",
    "hyphen-data",
    "ShaderCache",
    "Speech Recognition",
    "Subresource Filter",
];

static ROOT: OnceLock<Option<PathBuf>> = OnceLock::new();

/// The portable `data` folder, or `None` when the app uses the per-user folders.
pub fn data_root() -> Option<&'static Path> {
    ROOT.get()?.as_deref()
}

fn exe_dir() -> Option<PathBuf> {
    Some(std::env::current_exe().ok()?.parent()?.to_path_buf())
}

/// True for a portable copy, even one that had to fall back to the per-user folders.
pub fn is_portable_copy() -> bool {
    cfg!(target_os = "windows") && exe_dir().is_some_and(|dir| dir.join(MARKER_FILE).is_file())
}

/// `%LOCALAPPDATA%\com.inkstudio.app`, or `data` in portable mode.
#[cfg(target_os = "windows")]
pub fn windows_app_dir() -> Option<PathBuf> {
    windows_dir(APP_DIR, "")
}

/// `%LOCALAPPDATA%\<installed>`, or `data\<portable>` in portable mode.
#[cfg(target_os = "windows")]
pub fn windows_dir(installed: &str, portable: &str) -> Option<PathBuf> {
    match data_root() {
        Some(root) => Some(join_dir(root, portable)),
        None => Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join(installed)),
    }
}

/// `join("")` would add a trailing separator.
fn join_dir(root: &Path, name: &str) -> PathBuf {
    if name.is_empty() {
        root.to_path_buf()
    } else {
        root.join(name)
    }
}

/// Makes Tauri keep its folders, the WebView2 profile included, in the portable `data`.
pub fn apply_to_context(context: &mut tauri::Context<tauri::Wry>) {
    if let Some(root) = data_root() {
        context.config_mut().app.app_directories_override = Some(
            tauri::utils::config::AppDirectoriesOverride::Root(root.to_path_buf()),
        );
    }
}

/// Decides where this launch keeps its data. Must run before anything reads or writes a per-user
/// file and before WebView2 starts: it may ask to copy the existing data first.
#[cfg(target_os = "windows")]
pub fn init() {
    let root = exe_dir()
        .filter(|_| is_portable_copy())
        .and_then(|dir| prepare(&dir));
    let _ = ROOT.set(root);
}

#[cfg(not(target_os = "windows"))]
pub fn init() {}

#[cfg(target_os = "windows")]
fn prepare(dir: &Path) -> Option<PathBuf> {
    let data = dir.join(DATA_DIR);
    let first_launch = !data.is_dir();
    // The running copy takes over this launch (single instance), and its files are in use.
    if first_launch && another_instance_runs() {
        return None;
    }
    if let Err(err) = check_writable(if first_launch { dir } else { &data }) {
        message(
            &format!(
                "Ink Studio cannot write to its folder:\n{}\n({err})\n\nSettings and brushes will be \
                 kept in AppData instead. Move Ink Studio to another folder to use portable mode.",
                dir.display()
            ),
            false,
        );
        return None;
    }
    if !first_launch {
        return Some(data);
    }

    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let existing = local.filter(|base| base.join(APP_DIR).join(WEBVIEW_DIR).is_dir());
    let copy_from = existing.filter(|_| {
        message(
            "This portable copy of Ink Studio keeps its data in the \"data\" folder next to the \
             program.\n\nCopy your existing settings, brushes and recovery files from AppData \
             there? This can take a minute. The originals are not changed.\n\nChoose No to start \
             with default settings.",
            true,
        )
    });
    match create_data(dir, copy_from.as_deref()) {
        Ok(()) => Some(data),
        Err(err) => {
            message(
                &format!(
                    "Ink Studio could not prepare its \"data\" folder:\n{err}\n\nAppData is used this \
                     time, and nothing in it was changed. Ink Studio will try again at the next launch."
                ),
                false,
            );
            None
        }
    }
}

fn check_writable(dir: &Path) -> io::Result<()> {
    let probe = dir.join(format!(".inkstudio_probe_{}", std::process::id()));
    std::fs::write(&probe, b"ok")?;
    let _ = std::fs::remove_file(&probe);
    Ok(())
}

/// Creates `data` in `dir`, filled from the `%LOCALAPPDATA%` folder `local` when given.
fn create_data(dir: &Path, local: Option<&Path>) -> io::Result<()> {
    let data = dir.join(DATA_DIR);
    // `rename` would silently replace a file of that name
    if data.exists() {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!("{} is in the way", data.display()),
        ));
    }
    let partial = dir.join(PARTIAL_DIR);
    if partial.exists() {
        std::fs::remove_dir_all(&partial)?;
    }
    std::fs::create_dir(&partial)?;
    let filled = local.map_or(Ok(()), |local| {
        MOVED_DIRS.iter().try_for_each(|(from, to)| {
            let from = local.join(from);
            if from.is_dir() {
                copy_dir(&from, &join_dir(&partial, to), false)
            } else {
                Ok(())
            }
        })
    });
    let result = filled.and_then(|()| std::fs::rename(&partial, &data));
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&partial);
    }
    result
}

/// Copies files and folders, without links and the rebuildable WebView2 caches.
fn copy_dir(from: &Path, to: &Path, in_webview: bool) -> io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let (name, kind) = (entry.file_name(), entry.file_type()?);
        let (source, target) = (entry.path(), to.join(&name));
        if kind.is_dir() {
            if in_webview && WEBVIEW_CACHES.iter().any(|cache| name == *cache) {
                continue;
            }
            copy_dir(&source, &target, in_webview || name == WEBVIEW_DIR)?;
        } else if kind.is_file() && !(in_webview && name == "lockfile") {
            std::fs::copy(&source, &target).map_err(|err| {
                io::Error::new(err.kind(), format!("{}: {err}", source.display()))
            })?;
        }
    }
    Ok(())
}

/// The mutex of `tauri-plugin-single-instance`: held while any copy of the app runs.
#[cfg(target_os = "windows")]
fn another_instance_runs() -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::OpenMutexW;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    let name = wide(&format!("{APP_DIR}-sim"));
    unsafe {
        let mutex = OpenMutexW(SYNCHRONIZE, 0, name.as_ptr());
        if mutex.is_null() {
            return false;
        }
        CloseHandle(mutex);
    }
    true
}

/// A native message box, as no window of the app exists yet. With `ask`, returns the answer.
#[cfg(target_os = "windows")]
fn message(text: &str, ask: bool) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDYES, MB_ICONQUESTION, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND, MB_YESNO,
    };
    let style = if ask { MB_YESNO | MB_ICONQUESTION } else { MB_OK | MB_ICONWARNING };
    let (text, title) = (wide(text), wide("Ink Studio"));
    let answer = unsafe {
        MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), style | MB_SETFOREGROUND)
    };
    answer == IDYES
}

#[cfg(target_os = "windows")]
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ink_portable_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn put(path: PathBuf) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    #[test]
    fn existing_data_is_copied_without_webview_caches() {
        let (dir, local) = (temp("copy"), temp("local"));
        let app = local.join(APP_DIR);
        let profile = app.join(WEBVIEW_DIR).join("Default");
        put(app.join("performance.json"));
        // A folder of the app itself may be named like a cache
        put(app.join("Cache").join("own"));
        put(app.join(WEBVIEW_DIR).join("lockfile"));
        put(profile.join("Local Storage").join("leveldb").join("1.ldb"));
        put(profile.join("Cache").join("big"));
        put(local.join("inkstudio_recovery").join("s1").join("manifest.json"));
        // Left by an interrupted copy
        put(dir.join(PARTIAL_DIR).join("stale"));

        create_data(&dir, Some(&local)).unwrap();

        let data = dir.join(DATA_DIR);
        let copied = data.join(WEBVIEW_DIR);
        assert!(data.join("performance.json").is_file());
        assert!(data.join("Cache").join("own").is_file());
        assert!(copied.join("Default/Local Storage/leveldb/1.ldb").is_file());
        assert!(data.join("inkstudio_recovery/s1/manifest.json").is_file());
        assert!(!copied.join("Default/Cache").exists());
        assert!(!copied.join("lockfile").exists());
        assert!(!data.join("stale").exists());
        assert!(!dir.join(PARTIAL_DIR).exists());
        assert!(profile.join("Cache/big").is_file(), "the originals stay");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&local);
    }

    #[test]
    fn a_fresh_start_creates_an_empty_folder() {
        let dir = temp("fresh");
        create_data(&dir, None).unwrap();
        assert_eq!(std::fs::read_dir(dir.join(DATA_DIR)).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_named_data_is_never_replaced() {
        let (dir, local) = (temp("fail"), temp("fail_local"));
        put(local.join(APP_DIR).join("performance.json"));
        std::fs::write(dir.join(DATA_DIR), b"x").unwrap();
        assert!(create_data(&dir, Some(&local)).is_err());
        assert_eq!(std::fs::read(dir.join(DATA_DIR)).unwrap(), b"x");
        assert!(!dir.join(PARTIAL_DIR).exists());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&local);
    }

    #[test]
    fn a_copy_without_the_marker_is_not_portable() {
        assert!(!is_portable_copy());
        assert!(data_root().is_none());
    }
}
