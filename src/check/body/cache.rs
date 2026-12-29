//! A bounded set of successful, resource-free worker requests. Never save
//! author text, diagnostics, paths, or an answer that depends on the disk.
use blake3::{Hash, Hasher};
use std::{
    collections::HashSet,
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

const MAX: usize = 32_768;

pub(super) struct Cache {
    path: PathBuf,
    worker: Hasher,
    clean: HashSet<Hash>,
}

impl Cache {
    pub fn open() -> Option<Self> {
        let dir = env::var_os("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| env::home_dir().map(|p| p.join(".cache")))?;
        let mut worker = Hasher::new_derive_key("liveview check body-v2 contract 4 clean v1");
        // Packaged workers and Bun have immutable store paths. A development
        // build replaces its executable in place, so hash its actual bytes.
        if let (Some(bun), Some(bundle)) =
            (option_env!("LIVEVIEW_BUN"), option_env!("LIVEVIEW_WORKER"))
        {
            worker
                .update(bun.as_bytes())
                .update(&[0])
                .update(bundle.as_bytes());
        } else {
            let path = env::current_exe().ok()?.with_file_name("liveview-renderer");
            worker.update_reader(fs::File::open(path).ok()?).ok()?;
        }
        Some(Self::load(dir.join("liveview/check-v2"), worker))
    }

    pub(super) fn load(path: PathBuf, worker: Hasher) -> Self {
        let mut clean = HashSet::new();
        if let Ok(meta) = path.metadata()
            && meta.is_file()
            && meta.len() <= (MAX * 32) as u64
            && let Ok(bytes) = fs::read(&path)
        {
            for key in bytes.chunks_exact(32) {
                clean.insert(Hash::from_bytes(key.try_into().unwrap()));
            }
        }
        Self {
            path,
            worker,
            clean,
        }
    }

    pub fn key(&self, lang: &str, source: &str) -> Hash {
        self.worker
            .clone()
            .update(&(lang.len() as u64).to_le_bytes())
            .update(lang.as_bytes())
            .update(source.as_bytes())
            .finalize()
    }

    pub fn contains(&self, key: &Hash) -> bool {
        self.clean.contains(key)
    }

    pub fn save(&self, keys: impl Iterator<Item = Hash>) -> io::Result<()> {
        let parent = self.path.parent().unwrap_or(Path::new("."));
        fs::create_dir_all(parent)?;
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        let mut seen = HashSet::new();
        for key in keys
            .chain(self.clean.iter().copied())
            .filter(|k| seen.insert(*k))
            .take(MAX)
        {
            file.write_all(key.as_bytes())?;
        }
        file.persist(&self.path)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_worker_inputs_hit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cache");
        let cache = Cache::load(path.clone(), Hasher::new());
        cache.save([cache.key("en", "draft")].into_iter()).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().len(), 32);
        let cache = Cache::load(path.clone(), Hasher::new());
        assert!(cache.contains(&cache.key("en", "draft")));
        assert!(!cache.contains(&cache.key("zh", "draft")));
        assert!(!cache.contains(&cache.key("en", "changed")));
        let cache = Cache::load(path, Hasher::new_derive_key("different worker"));
        assert!(!cache.contains(&cache.key("en", "draft")));
    }
}
