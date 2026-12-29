//! Objects as plain files: `objects/<first two characters>/<key>`.
//!
//! A key is a content hash, or a hash with a derivative's suffix. An object
//! never changes, so a file is complete or absent: it is written under another
//! name, synced, and renamed.

use std::io::Write;
use std::path::{Path, PathBuf};

use async_trait::async_trait;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use super::content::BlobStore;
use super::range::{RangeSpec, RangedBlob};

/// Where unfinished files are, on the same file system as the finished ones.
const UNFINISHED: &str = ".unfinished";
/// An unfinished file this old was left by a crash.
const ABANDONED: std::time::Duration = std::time::Duration::from_secs(24 * 3600);

#[derive(Clone, Debug)]
pub struct FileStore {
    root: PathBuf,
}

impl FileStore {
    /// Use `root`, and create it when it is missing.
    pub fn open(root: &Path) -> Result<Self, String> {
        create_private_dir(&root.join(UNFINISHED))
            .map_err(|error| format!("objects {}: {error}", root.display()))?;
        Ok(Self {
            root: root.to_owned(),
        })
    }

    /// The file of `key`. Requests name keys, so only the characters of a hash
    /// and its suffix pass: no separator, and no name that starts with a dot.
    fn path(&self, key: &str) -> Result<PathBuf, String> {
        let plain = |byte: u8| byte.is_ascii_alphanumeric() || b"._-".contains(&byte);
        if !(3..=255).contains(&key.len()) || !key.bytes().all(plain) || key.starts_with('.') {
            return Err("not an object key".into());
        }
        Ok(self.root.join(&key[..2]).join(key))
    }

    /// The size of an object, or `None` when it is not stored.
    pub async fn size(&self, key: &str) -> Result<Option<u64>, String> {
        match tokio::fs::metadata(self.path(key)?).await {
            Ok(metadata) => Ok(Some(metadata.len())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("object {key}: {error}")),
        }
    }

    /// Remove an object; one that is already gone is no error.
    pub async fn delete(&self, key: &str) -> Result<(), String> {
        match tokio::fs::remove_file(self.path(key)?).await {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                Err(format!("delete object {key}: {error}"))
            }
            _ => Ok(()),
        }
    }

    /// The keys of all stored objects.
    pub fn keys(&self) -> std::io::Result<Vec<String>> {
        let mut keys = Vec::new();
        for shard in std::fs::read_dir(&self.root)? {
            let shard = shard?;
            if shard.file_name() == UNFINISHED {
                continue;
            }
            for object in std::fs::read_dir(shard.path())? {
                keys.push(object?.file_name().to_string_lossy().into_owned());
            }
        }
        Ok(keys)
    }

    /// Remove what crashed writers left behind.
    pub fn sweep(&self) -> std::io::Result<()> {
        for entry in std::fs::read_dir(self.root.join(UNFINISHED))? {
            let entry = entry?;
            let age = entry.metadata()?.modified()?.elapsed().unwrap_or_default();
            if age > ABANDONED {
                std::fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }
}

#[async_trait]
impl BlobStore for FileStore {
    async fn get(&self, key: &str) -> Result<Vec<u8>, String> {
        tokio::fs::read(self.path(key)?)
            .await
            .map_err(|error| format!("object {key}: {error}"))
    }

    /// The MIME type is in the asset row, not here.
    async fn put_if_absent(&self, key: &str, bytes: Vec<u8>, _mime: &str) -> Result<(), String> {
        if self.size(key).await?.is_some() {
            return Ok(());
        }
        let path = self.path(key)?;
        let unfinished = self.root.join(UNFINISHED);
        tokio::task::spawn_blocking(move || write(&unfinished, &path, &bytes))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| format!("write object {key}: {error}"))
    }

    async fn get_range(&self, key: &str, range: RangeSpec) -> Result<RangedBlob, String> {
        let say = |error: std::io::Error| format!("object {key}: {error}");
        let mut file = tokio::fs::File::open(self.path(key)?).await.map_err(say)?;
        let total = file.metadata().await.map_err(say)?.len();
        let Some((start, end)) = range.resolve(total) else {
            return Ok(RangedBlob::Unsatisfiable { total });
        };
        file.seek(std::io::SeekFrom::Start(start))
            .await
            .map_err(say)?;
        let mut bytes = vec![0; (end - start + 1) as usize];
        file.read_exact(&mut bytes).await.map_err(say)?;
        Ok(RangedBlob::Partial {
            bytes,
            start,
            end,
            total,
        })
    }
}

fn write(unfinished: &Path, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let shard = path.parent().expect("an object is in a directory");
    if !shard.exists() {
        create_private_dir(shard)?;
        // The new directory entry must be as durable as the file in it.
        sync_dir(shard.parent().expect("a shard is in the object directory"))?;
    }
    let mut file = tempfile::NamedTempFile::new_in(unfinished)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    sync_dir(shard)
}

fn sync_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::File::open(dir)?.sync_all()
}

/// The file that a publisher or an import locks for its whole run.
const LOCK: &str = "publish.lock";

/// Lock the store in `dir` for one writer of its deployment, or return `None`
/// while another process has it. The kernel drops the lock with the process,
/// also when it is killed; a suspended process keeps it.
pub(super) fn try_lock(dir: &Path) -> Result<Option<std::fs::File>, String> {
    let path = dir.join(LOCK);
    let say = |error: std::io::Error| format!("{}: {error}", path.display());
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let file = options.open(&path).map_err(say)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(error)) => Err(say(error)),
    }
}

/// Create a directory and its parents, readable by the owner only.
pub(super) fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "ab0123";

    fn open() -> (tempfile::TempDir, FileStore) {
        let dir = tempfile::tempdir().unwrap();
        let files = FileStore::open(&dir.path().join("objects")).unwrap();
        (dir, files)
    }

    #[tokio::test]
    async fn an_object_is_written_once_and_read_back() {
        let (dir, files) = open();
        assert_eq!(files.size(KEY).await.unwrap(), None);
        assert!(files.get(KEY).await.is_err());
        files
            .put_if_absent(KEY, b"hello".to_vec(), "")
            .await
            .unwrap();
        files
            .put_if_absent(KEY, b"other".to_vec(), "")
            .await
            .unwrap();
        assert_eq!(files.get(KEY).await.unwrap(), b"hello");
        assert_eq!(files.size(KEY).await.unwrap(), Some(5));
        assert!(dir.path().join("objects/ab/ab0123").is_file());
        let unfinished = dir.path().join("objects/.unfinished");
        assert_eq!(std::fs::read_dir(unfinished).unwrap().count(), 0);
        files.delete(KEY).await.unwrap();
        files.delete(KEY).await.unwrap();
        assert_eq!(files.size(KEY).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_range_reads_only_its_bytes() {
        let (_dir, files) = open();
        files
            .put_if_absent(KEY, (0..10).collect(), "")
            .await
            .unwrap();
        for (range, bytes) in [
            ("bytes=2-4", vec![2, 3, 4]),
            ("bytes=8-99", vec![8, 9]),
            ("bytes=-1", vec![9]),
        ] {
            let range = RangeSpec::parse(range).unwrap();
            assert_eq!(
                files.get_range(KEY, range).await.unwrap(),
                RangedBlob::from_full((0..10).collect(), range)
            );
            assert!(matches!(
                files.get_range(KEY, range).await.unwrap(),
                RangedBlob::Partial { bytes: read, .. } if read == bytes
            ));
        }
        let past = RangeSpec::parse("bytes=10-").unwrap();
        assert_eq!(
            files.get_range(KEY, past).await.unwrap(),
            RangedBlob::Unsatisfiable { total: 10 }
        );
    }

    #[tokio::test]
    async fn a_key_cannot_leave_the_directory() {
        let (dir, files) = open();
        std::fs::write(dir.path().join("secret"), "x").unwrap();
        for key in [
            "",
            "..",
            "../secret",
            "a/../../secret",
            "/etc/passwd",
            "..secret",
            ".unfinished",
            "ab\\cd",
            "ab\0cd",
        ] {
            assert!(files.get(key).await.is_err(), "{key:?}");
            assert!(files.delete(key).await.is_err(), "{key:?}");
            assert!(files.put_if_absent(key, vec![1], "").await.is_err());
        }
        assert!(dir.path().join("secret").exists());
        // A derivative's key has a suffix.
        let tail = format!("{}.tail.op24.0123", "a".repeat(64));
        files.put_if_absent(&tail, vec![1], "").await.unwrap();
        assert_eq!(files.get(&tail).await.unwrap(), [1]);
    }
}
