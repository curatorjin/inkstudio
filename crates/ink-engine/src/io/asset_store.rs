//! Files that documents only refer to by the SHA-256 of their content (`<prefix><hash>`).
//!
//! `.ink` files embed the original bytes (`<folder>/<hash>.bin`). Crash-recovery checkpoints do not
//! hold them, so every file is also kept in a cache folder on disk, where a restored session finds
//! it again.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

const UNUSED_FILE_LIFETIME: Duration = Duration::from_secs(30 * 24 * 60 * 60);

struct Source {
    bytes: Arc<Vec<u8>>,
    on_disk: bool,
    last_used: u64,
}

#[derive(Default)]
struct Registry {
    dir: Option<PathBuf>,
    sources: HashMap<String, Source>,
    clock: u64,
}

pub(crate) struct AssetStore {
    /// Start of every id, with the colon.
    prefix: &'static str,
    /// Folder inside `.ink` files.
    folder: &'static str,
    max_bytes: usize,
    /// Above this, files that are safely on disk are dropped from memory, oldest first.
    max_memory: usize,
    registry: Mutex<Registry>,
}

fn is_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

impl AssetStore {
    pub fn new(prefix: &'static str, folder: &'static str, max_bytes: usize, max_memory: usize) -> Self {
        Self { prefix, folder, max_bytes, max_memory, registry: Mutex::default() }
    }

    pub fn max_bytes(&self) -> usize {
        self.max_bytes
    }

    /// The hash part of a well-formed id. Ids come from files, so nothing else may reach a path.
    fn hash_of<'a>(&self, id: &'a str) -> Option<&'a str> {
        id.strip_prefix(self.prefix).filter(|hash| is_hash(hash))
    }

    pub fn zip_path(&self, id: &str) -> Option<String> {
        self.hash_of(id).map(|hash| format!("{}/{hash}.bin", self.folder))
    }

    pub fn id_from_zip_path(&self, path: &str) -> Option<String> {
        let hash = path.strip_prefix(self.folder)?.strip_prefix('/')?.strip_suffix(".bin")?;
        is_hash(hash).then(|| format!("{}{hash}", self.prefix))
    }

    /// Sets the cache folder and removes files that no document has used for a month.
    pub fn set_dir(&self, dir: PathBuf) -> std::io::Result<()> {
        std::fs::create_dir_all(&dir)?;
        for entry in std::fs::read_dir(&dir)?.flatten() {
            let age = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| SystemTime::now().duration_since(t).ok());
            if age.is_some_and(|age| age > UNUSED_FILE_LIFETIME) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
        self.registry.lock().dir = Some(dir);
        Ok(())
    }

    /// Stores bytes under the id made of their hash.
    pub fn insert_new(&self, bytes: Vec<u8>) -> Result<String, String> {
        use sha2::{Digest, Sha256};
        let mut id = self.prefix.to_string();
        for b in Sha256::digest(&bytes) {
            id.push_str(&format!("{b:02x}"));
        }
        self.insert(&id, bytes)?;
        Ok(id)
    }

    pub fn insert(&self, id: &str, bytes: Vec<u8>) -> Result<(), String> {
        let Some(hash) = self.hash_of(id) else {
            return Err(format!("Invalid file id: {id}"));
        };
        if bytes.is_empty() || bytes.len() > self.max_bytes {
            return Err("The file is empty or too large".to_string());
        }
        let mut registry = self.registry.lock();
        if registry.sources.contains_key(id) {
            return Ok(());
        }
        let on_disk = registry.write_to_disk(hash, &bytes);
        registry.remember(id, Arc::new(bytes), on_disk, self.max_memory);
        Ok(())
    }

    pub fn get(&self, id: &str) -> Option<Arc<Vec<u8>>> {
        let hash = self.hash_of(id)?;
        let mut registry = self.registry.lock();
        registry.clock += 1;
        let now = registry.clock;
        if let Some(source) = registry.sources.get_mut(id) {
            source.last_used = now;
            return Some(Arc::clone(&source.bytes));
        }
        let path = registry.file(hash)?;
        let bytes = Arc::new(std::fs::read(&path).ok().filter(|b| !b.is_empty())?);
        touch(&path);
        registry.remember(id, Arc::clone(&bytes), true, self.max_memory);
        Some(bytes)
    }

    #[cfg(test)]
    pub fn forget(&self, id: &str) {
        self.registry.lock().sources.remove(id);
    }

    #[cfg(test)]
    pub fn forget_dir(&self) {
        self.registry.lock().dir = None;
    }
}

impl Registry {
    fn file(&self, hash: &str) -> Option<PathBuf> {
        Some(self.dir.as_ref()?.join(format!("{hash}.bin")))
    }

    /// Writes through a temporary file, so a crash never leaves half a file under its final name.
    fn write_to_disk(&self, hash: &str, bytes: &[u8]) -> bool {
        let Some(path) = self.file(hash) else {
            return false;
        };
        if path.is_file() {
            touch(&path);
            return true;
        }
        let tmp = path.with_extension(format!("tmp{}", std::process::id()));
        let written = std::fs::write(&tmp, bytes).and_then(|()| std::fs::rename(&tmp, &path));
        if written.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        written.is_ok()
    }

    fn remember(&mut self, id: &str, bytes: Arc<Vec<u8>>, on_disk: bool, max_memory: usize) {
        self.clock += 1;
        let last_used = self.clock;
        self.sources.insert(id.to_string(), Source { bytes, on_disk, last_used });
        while self.sources.values().map(|s| s.bytes.len()).sum::<usize>() > max_memory {
            let oldest = self
                .sources
                .iter()
                .filter(|(key, s)| s.on_disk && key.as_str() != id)
                .min_by_key(|(_, s)| s.last_used)
                .map(|(key, _)| key.clone());
            let Some(oldest) = oldest else {
                break;
            };
            self.sources.remove(&oldest);
        }
    }
}

fn touch(path: &std::path::Path) {
    if let Ok(file) = std::fs::File::options().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}
