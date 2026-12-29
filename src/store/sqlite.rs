//! [`SqliteStore`]: the deployed content store. This module opens it and reads
//! the catalog, chapters and assets, and keeps the reader's own state. The other
//! parts are in [`super::publish`], [`super::speech`], [`super::jobs`] and
//! [`super::scripts`].

use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use serde_json::json;

use super::blobs::put_blob;
use super::bodies::{self, Body, Packed};
use super::content::{BlobStore, ContentStore};
use super::db::{Db, Statement, statement};
use super::files::{FileStore, create_private_dir};
use super::jobs::ChapterOf;
use super::model::{
    AssetRecord, AudioBake, AudioRollup, BookRecord, ChapterRecord, DagArtwork, DagChapter,
    EditionRecord, LegacyAudioAsset, ManifestChapter, ProgressEntry, RenditionRecord,
};
use super::scripts;
use super::speech::{SpeechAsset, SpeechSource};
use crate::library::{Change, Directory, Library, LibraryError};
use crate::speech::{Recipe, SpeechConfig, SpeechPolicy};

pub const DATABASE: &str = "liveview.db";
pub const OBJECTS: &str = "objects";
pub const SCRIPTS: &str = "scripts";

/// How long a writer waits for the deletion of the object it wants to write.
const CONDEMNED_WAIT: Duration = Duration::from_secs(10);

/// The manifest root clients compare: the Merkle deploy root qualified by the
/// served-content epoch, so a change that does not move the Merkle root (audio
/// baked after a sync) still changes `/api/root`, `/api/dag`, their ETags and
/// the server's dag cache. Clients treat the value as an opaque token; epoch 0
/// (a deploy predating the epoch) keeps the bare root.
pub(crate) fn manifest_root(root: &str, epoch: i64) -> String {
    if epoch == 0 {
        root.to_string()
    } else {
        format!("{root}.{epoch}")
    }
}

/// The one row of `server_state` that everything else is checked against.
#[derive(Clone, Debug, PartialEq, Eq, sqlx::FromRow)]
pub struct ServerState {
    pub root_hash: Option<String>,
    pub content_epoch: i64,
    pub deployed_at: i64,
    pub policy_revision: i64,
    pub publish_token: Option<String>,
}

impl ServerState {
    /// What a publish changes and nothing else does.
    pub fn deployment(&self) -> (Option<String>, i64) {
        (self.root_hash.clone(), self.deployed_at)
    }
}

/// A chapter row with the name of its body.
#[derive(sqlx::FromRow)]
struct StoredChapter {
    #[sqlx(flatten)]
    chapter: ChapterRecord,
    body_hash: Option<String>,
}

#[derive(Clone)]
pub struct SqliteStore {
    pub(super) db: Db,
    pub(super) files: FileStore,
    pub(super) scripts: FileStore,
}

impl SqliteStore {
    /// Open the store in `dir`, and create what is missing.
    pub async fn open(dir: &Path) -> Result<Self, String> {
        create_private_dir(dir).map_err(|error| format!("store {}: {error}", dir.display()))?;
        Self::open_as(dir, DATABASE).await
    }

    /// Open the store in `dir` with its database under another file name.
    pub(super) async fn open_as(dir: &Path, database: &str) -> Result<Self, String> {
        Ok(Self {
            db: Db::open(&dir.join(database)).await?,
            files: FileStore::open(&dir.join(OBJECTS))?,
            scripts: FileStore::open(&dir.join(SCRIPTS))?,
        })
    }

    pub fn files(&self) -> &FileStore {
        &self.files
    }

    pub fn db(&self) -> &Db {
        &self.db
    }

    pub async fn state(&self) -> Result<ServerState, String> {
        self.db
            .row(statement("state"))
            .await?
            .ok_or_else(|| "the store has no state row".to_owned())
    }

    /// Store an object whose name is already known.
    pub(crate) async fn put_packed(&self, packed: Packed, mime: &str) -> Result<String, String> {
        let Packed { hash, bytes } = packed;
        self.upsert_asset(&hash, mime, bytes.len() as i64).await?;
        self.files.put_if_absent(&hash, bytes, mime).await?;
        Ok(hash)
    }

    pub async fn put_body(&self, body: &Body) -> Result<String, String> {
        self.put_packed(body.pack()?, bodies::BODY_MIME).await
    }

    pub async fn put_tree(&self, json: &str) -> Result<String, String> {
        self.put_packed(bodies::pack_tree(json)?, bodies::TREE_MIME)
            .await
    }

    pub async fn put_blob(&self, bytes: Vec<u8>, mime: &str) -> Result<String, String> {
        put_blob(self, &self.files, bytes, mime).await
    }

    pub async fn legacy_audio_assets(&self) -> Result<Vec<LegacyAudioAsset>, String> {
        self.db.rows(statement("legacy_audio")).await
    }

    /// Switch all chapter references from a legacy audio asset to its canonical
    /// replacement. The old asset row remains until normal sync GC, providing a
    /// rollback window and keeping deletion in the existing verified GC path.
    pub async fn replace_audio_hash(&self, old: &str, new: &str) -> Result<u64, String> {
        let changes = self
            .db
            .batch(vec![
                objects_fence(&[new]),
                statement("audio_replace_epoch").bind(old),
                statement("audio_replace").bind(old).bind(new),
                statement("objects_fence_end"),
            ])
            .await?;
        if changes[0] == 0 {
            return Err(OBJECTS_GONE.into());
        }
        Ok(changes[2])
    }

    // ── Library organization ─────────────────────────────────────────────────

    async fn library(&self) -> Result<Option<Library>, String> {
        let row: Option<(i64, String)> = self.db.row(statement("library")).await?;
        row.map(|(_, snapshot)| decode(&snapshot)).transpose()
    }

    /// The first library puts each book into a directory for its collection.
    async fn create_library(&self) -> Result<Library, String> {
        let books: Vec<(String, Option<String>)> = self.db.rows(statement("library_books")).await?;
        let mut initial = Library::default();
        for (slug, collection) in books {
            let name = collection.as_deref().map(str::trim).unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            let id = format!("import-{}", blake3::hash(name.as_bytes()).to_hex());
            if !initial.directories.iter().any(|d| d.id == id) {
                initial.directories.push(Directory {
                    id: id.clone(),
                    name: name.to_owned(),
                    parent: None,
                });
            }
            initial.placements.insert(slug, id);
        }
        self.db
            .execute(statement("library_create").bind(encode(&initial)?))
            .await?;
        // Another request may have created it first.
        self.library()
            .await?
            .ok_or_else(|| "the library was not created".to_owned())
    }
}

/// A batch that starts with this and ends with `objects_fence_end` applies only
/// when all `hashes` are registered. A writer that was suspended for longer than
/// the grace period may have lost them; its work has to be done again.
pub(super) fn objects_fence(hashes: &[&str]) -> Statement {
    statement("objects_fence").bind(json!(hashes).to_string())
}

pub(super) const OBJECTS_GONE: &str = "the new objects were collected before they were used";

fn encode(value: &impl serde::Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|error| error.to_string())
}

fn decode<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, String> {
    serde_json::from_str(text).map_err(|error| error.to_string())
}

#[async_trait]
impl ContentStore for SqliteStore {
    async fn has_documents(&self) -> Result<bool, String> {
        Ok(self
            .db
            .row::<(i64,)>(statement("has_documents"))
            .await?
            .is_some())
    }
    async fn document_hash(
        &self,
        book: &str,
        rendition: &str,
        lang: &str,
        path: &str,
        fallback: &str,
    ) -> Result<Option<String>, String> {
        let row: Option<(Option<String>,)> = self
            .db
            .row(
                statement("document_hash")
                    .chapter(book, rendition, lang, path)
                    .bind(fallback),
            )
            .await?;
        Ok(row.and_then(|r| r.0))
    }

    async fn document_resources(
        &self,
        book: Option<&str>,
    ) -> Result<Vec<super::model::DocumentResource>, String> {
        self.db
            .rows(statement("document_resources").bind(book))
            .await
    }

    async fn preparation_status(&self, paused: Option<bool>) -> Result<serde_json::Value, String> {
        self.prepared(paused).await
    }

    async fn speech_policy(&self, book: &str, rendition: &str) -> Result<SpeechPolicy, String> {
        Ok(self.policy(book, rendition).await?.policy)
    }

    async fn set_speech_scope(
        &self,
        book: Option<&str>,
        rendition: Option<&str>,
        chapter: Option<&str>,
        config: &SpeechConfig,
    ) -> Result<(), String> {
        self.write_speech_scope(book, rendition, chapter, config)
            .await
    }

    async fn speech_config(&self, book: &str, rendition: &str) -> Result<SpeechConfig, String> {
        Ok(self.policy(book, rendition).await?.policy.rendition)
    }

    async fn speech_sources(&self, book: &str) -> Result<Vec<SpeechSource>, String> {
        self.db.rows(statement("speech_sources").bind(book)).await
    }

    async fn speech_assets(&self, book: Option<&str>) -> Result<Vec<SpeechAsset>, String> {
        self.db.rows(statement("speech_assets").bind(book)).await
    }

    async fn queue_speech(&self, row: &ChapterRecord, recipe: &Recipe) -> Result<(), String> {
        self.ask_for_speech(row, recipe).await
    }

    async fn library_get(&self) -> Result<Library, String> {
        match self.library().await? {
            Some(library) => Ok(library),
            None => self.create_library().await,
        }
    }

    async fn library_change(&self, change: &Change) -> Result<Library, LibraryError> {
        let current = self.library_get().await?;
        if change.revision != current.revision {
            return Err(LibraryError::Conflict);
        }
        let next = if let Some(revision) = change.undo_revision {
            if !change.operations.is_empty() {
                return Err(LibraryError::Invalid(
                    "Undo cannot include other operations".into(),
                ));
            }
            let archived: Option<(String,)> = self
                .db
                .row(statement("library_archived").bind(revision as i64))
                .await?;
            let (snapshot,) =
                archived.ok_or_else(|| LibraryError::Invalid("Change not found".into()))?;
            let mut previous: Library = decode(&snapshot)?;
            previous.revision = current.revision + 1;
            previous
        } else {
            let books: Vec<(String,)> = self.db.rows(statement("publish_book_keys")).await?;
            current.apply(change, &books.into_iter().map(|(slug,)| slug).collect())?
        };
        if change.dry_run {
            return Ok(next);
        }
        let revision = current.revision as i64;
        let changes = self
            .db
            .batch(vec![
                statement("library_archive")
                    .bind(revision)
                    .bind(now_millis()),
                statement("library_swap")
                    .bind(revision)
                    .bind(next.revision as i64)
                    .bind(encode(&next)?),
            ])
            .await?;
        if changes[1] == 0 {
            return Err(LibraryError::Conflict);
        }
        Ok(next)
    }

    async fn list_books(&self) -> Result<Vec<BookRecord>, String> {
        self.db.rows(statement("books")).await
    }

    async fn list_renditions(&self, book_slug: &str) -> Result<Vec<RenditionRecord>, String> {
        self.db.rows(statement("renditions").bind(book_slug)).await
    }

    async fn list_editions(
        &self,
        book_slug: &str,
        rendition: &str,
    ) -> Result<Vec<EditionRecord>, String> {
        self.db
            .rows(statement("editions").bind(book_slug).bind(rendition))
            .await
    }

    async fn get_chapter(
        &self,
        book_slug: &str,
        rendition: &str,
        lang: &str,
        rel_path: &str,
    ) -> Result<Option<ChapterRecord>, String> {
        let mut missing: Option<(String, String)> = None;
        loop {
            let row: Option<StoredChapter> = self
                .db
                .row(statement("chapter").chapter(book_slug, rendition, lang, rel_path))
                .await?;
            let Some(StoredChapter {
                mut chapter,
                body_hash,
            }) = row
            else {
                return Ok(None);
            };
            let Some(hash) = body_hash else {
                return Ok(Some(chapter));
            };
            match self.files.get(&hash).await {
                Ok(bytes) => {
                    let body = Body::unpack(&bytes)?;
                    chapter.html = body.html;
                    chapter.markdown = body.source;
                    return Ok(Some(chapter));
                }
                // A publish may have replaced the body after the row was read.
                Err(error) => match missing.replace((hash.clone(), error)) {
                    Some((before, error)) if before == hash => return Err(error),
                    _ => {}
                },
            }
        }
    }

    async fn get_asset(&self, content_hash: &str) -> Result<Option<AssetRecord>, String> {
        self.db.row(statement("asset").bind(content_hash)).await
    }

    /// Every registration defers the collection of the object, so writers
    /// register before they write. An object that is being deleted cannot be
    /// registered: wait until it is gone.
    async fn upsert_asset(&self, content_hash: &str, mime: &str, size: i64) -> Result<(), String> {
        let started = std::time::Instant::now();
        loop {
            self.db
                .execute(
                    statement("asset_register")
                        .bind(json!([[content_hash, mime, size]]).to_string())
                        .bind(now_millis()),
                )
                .await?;
            // Only the row itself proves the registration: a condemned one may
            // have refused it and be gone by now.
            let live: Option<(String,)> = self
                .db
                .row(statement("asset_live").bind(content_hash))
                .await?;
            if live.is_some() {
                return Ok(());
            }
            if started.elapsed() > CONDEMNED_WAIT {
                return Err(format!("object {content_hash} is being deleted"));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    async fn speech_script(&self, row: &ChapterRecord) -> Result<Vec<String>, String> {
        match &row.speech_hash {
            Some(hash) => scripts::unpack(&self.scripts.get(hash).await?),
            None => Ok(Vec::new()),
        }
    }

    async fn book_pack(&self, book: &str) -> Result<Option<String>, String> {
        let pack: Option<(Option<String>,)> =
            self.db.row(statement("book_pack").bind(book)).await?;
        Ok(pack.and_then(|(hash,)| hash))
    }

    async fn audio_on(&self, book: &str) -> Result<bool, String> {
        self.is_audio_on(book).await
    }

    async fn set_audio(
        &self,
        book: &str,
        on: bool,
        first: Option<ChapterOf<'_>>,
        ts: Option<i64>,
    ) -> Result<(), String> {
        self.switch_audio(book, on, first, write_time(ts)).await
    }

    async fn get_site_tree(&self, rendition: &str) -> Result<Option<String>, String> {
        let mut missing: Option<(String, String)> = None;
        loop {
            let hash: Option<(Option<String>,)> =
                self.db.row(statement("tree_hash").bind(rendition)).await?;
            let Some(hash) = hash.and_then(|(hash,)| hash) else {
                return Ok(None);
            };
            match self.files.get(&hash).await {
                Ok(bytes) => return bodies::unpack_tree(&bytes).map(Some),
                // As in `get_chapter`.
                Err(error) => match missing.replace((hash.clone(), error)) {
                    Some((before, error)) if before == hash => return Err(error),
                    _ => {}
                },
            }
        }
    }

    async fn set_chapter_audio(&self, bake: &AudioBake<'_>) -> Result<bool, String> {
        self.bake_audio(bake).await
    }

    async fn progress_for_book(&self, slug: &str) -> Result<Vec<ProgressEntry>, String> {
        self.db.rows(statement("progress_book").bind(slug)).await
    }

    async fn progress_recent_per_rendition(&self) -> Result<Vec<ProgressEntry>, String> {
        self.db.rows(statement("progress_recent")).await
    }

    async fn progress_upsert(
        &self,
        path: &str,
        scroll: f64,
        ts: Option<i64>,
    ) -> Result<bool, String> {
        // Installed readers send no device and no block.
        let put = statement("progress_put")
            .bind(path)
            .bind(scroll.clamp(0.0, 1.0))
            .bind(write_time(ts))
            .bind("")
            .bind(None::<String>)
            .bind(None::<f64>);
        Ok(self.db.execute(put).await? > 0)
    }

    async fn settings_all(&self) -> Result<Vec<(String, String)>, String> {
        let rows: Vec<(String, String, i64)> = self.db.rows(statement("settings")).await?;
        Ok(rows
            .into_iter()
            .map(|(key, value, _)| (key, value))
            .collect())
    }

    async fn settings_set(&self, key: &str, value: &str, ts: Option<i64>) -> Result<bool, String> {
        let put = statement("settings_put")
            .bind(key)
            .bind(value)
            .bind(write_time(ts));
        Ok(self.db.execute(put).await? > 0)
    }

    async fn audio_rollup(&self) -> Result<Vec<AudioRollup>, String> {
        self.db.rows(statement("audio_rollup")).await
    }

    async fn manifest_root(&self) -> Result<Option<String>, String> {
        let state = self.state().await?;
        Ok(state
            .root_hash
            .map(|root| manifest_root(&root, state.content_epoch)))
    }

    async fn manifest_chapters(&self, slug: &str) -> Result<Vec<ManifestChapter>, String> {
        self.db
            .rows(statement("manifest_chapters").bind(slug))
            .await
    }

    async fn dag_chapters(&self) -> Result<Vec<DagChapter>, String> {
        self.db.rows(statement("dag_chapters")).await
    }

    async fn dag_artwork(&self) -> Result<Vec<DagArtwork>, String> {
        self.db.rows(statement("dag_artwork")).await
    }
}

/// The last-write-wins stamp for a client write: its edit time, never later
/// than now. A device whose clock runs ahead would otherwise stamp every write
/// in the future and reject other devices' newer edits until real time caught up.
fn write_time(ts: Option<i64>) -> i64 {
    let now = now_millis();
    ts.map_or(now, |ts| ts.min(now))
}

pub(crate) fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// A name that nobody else has, for a lease.
pub(super) fn random_token() -> Result<String, String> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|error| error.to_string())?;
    Ok(blake3::hash(&random).to_hex().to_string())
}

#[cfg(test)]
mod tests {
    use super::super::testing::{Fixture, chapter};
    use super::*;
    use crate::library::Operation;

    #[test]
    fn write_time_never_lies_in_the_future() {
        let now = now_millis();
        assert_eq!(write_time(Some(1_000)), 1_000);
        let future = write_time(Some(now + 3_600_000));
        assert!(future >= now && future < now + 60_000);
        assert!(write_time(None) >= now);
    }

    #[test]
    fn manifest_root_is_the_bare_root_until_the_epoch_moves() {
        assert_eq!(manifest_root("abc", 0), "abc");
        assert_eq!(manifest_root("abc", 7), "abc.7");
        assert_ne!(manifest_root("abc", 7), manifest_root("abc", 8));
    }

    #[tokio::test]
    async fn a_chapter_and_an_asset_are_read_back() {
        let store = Fixture::new().await;
        store.book("t-book").await;
        store
            .chapter(&chapter("t-book", "00.md", "h0", "潮汐"))
            .await;
        let read = |path: &'static str| store.get_chapter("t-book", "text", "en", path);
        let row = read("00.md").await.unwrap().unwrap();
        assert_eq!(row.html.as_deref(), Some("<p>潮汐</p>"));
        assert_eq!(row.markdown.as_deref(), Some("潮汐"));
        assert!(read("01.md").await.unwrap().is_none());
        // The manifest counts bytes, not characters.
        assert_eq!(store.dag_chapters().await.unwrap()[0].html_bytes, Some(13));

        let hash = store.put_blob(vec![1, 2, 3], "image/png").await.unwrap();
        let asset = store.get_asset(&hash).await.unwrap().unwrap();
        assert_eq!((asset.mime.as_str(), asset.size), ("image/png", 3));
        assert_eq!(store.files().get(&hash).await.unwrap(), [1, 2, 3]);
        assert!(store.get_asset("absent").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_registration_that_meets_a_deletion_leaves_a_row() {
        let store = Fixture::new().await;
        store.registered(&["object"]).await;
        store.condemn_assets().await;
        // Without a free reader the writer stops after its first statement.
        let writer = store.reopen().await;
        let readers = writer.db.all_readers().await;
        let writing =
            tokio::spawn(async move { writer.upsert_asset("object", "image/png", 1).await });
        tokio::time::sleep(Duration::from_millis(200)).await;
        let finish = statement("gc_finish").bind(json!(["object"]).to_string());
        assert_eq!(store.db.execute(finish).await.unwrap(), 1);
        drop(readers);
        writing.await.unwrap().unwrap();
        assert!(store.get_asset("object").await.unwrap().is_some());
    }

    #[tokio::test]
    async fn a_lost_body_is_an_error_and_not_an_empty_chapter() {
        let store = Fixture::new().await;
        store.book("t-lost").await;
        store
            .chapter(&chapter("t-lost", "00.md", "h0", "words"))
            .await;
        let body = Body::new(Some("<p>words</p>".into()), Some("words".into()));
        let hash = body.pack().unwrap().hash;
        store.files().delete(&hash).await.unwrap();
        let read = store.get_chapter("t-lost", "text", "en", "00.md").await;
        assert!(read.is_err());
    }

    #[tokio::test]
    async fn the_newest_progress_and_setting_win() {
        let store = Fixture::new().await;
        let put = |path, scroll, ts| store.progress_upsert(path, scroll, ts);
        assert!(put("bk/01", 0.42, Some(1000)).await.unwrap());
        assert!(put("bk/01", 0.55, Some(2000)).await.unwrap());
        // An offline device that sends late must not undo a newer position.
        assert!(!put("bk/01", 0.10, Some(1500)).await.unwrap());
        // The same write again is accepted and changes nothing.
        assert!(put("bk/01", 0.55, Some(2000)).await.unwrap());
        let rows = store.progress_for_book("bk").await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].scroll, rows[0].updated_at), (0.55, 2000));
        put("clamped/01", 7.5, None).await.unwrap();
        assert_eq!(
            store.progress_for_book("clamped").await.unwrap()[0].scroll,
            1.0
        );

        assert!(store.settings_set("rate", "1.5", Some(2000)).await.unwrap());
        assert!(!store.settings_set("rate", "1.0", Some(1000)).await.unwrap());
        assert_eq!(
            store.settings_all().await.unwrap(),
            [("rate".to_owned(), "1.5".to_owned())]
        );
    }

    #[tokio::test]
    async fn progress_is_read_by_book_and_by_reading_mode() {
        let store = Fixture::new().await;
        for (path, ts) in [
            ("bk", 1),
            ("bk/01", 2),
            ("bk/02", 3),
            ("bk/00.spoken.md", 1),
            ("bk-2/01", 5),
            ("aXb/01", 4),
        ] {
            store.progress_upsert(path, 0.5, Some(ts)).await.unwrap();
        }
        let paths = |rows: Vec<ProgressEntry>| -> Vec<String> {
            rows.into_iter().map(|row| row.path).collect()
        };
        assert_eq!(
            paths(store.progress_for_book("bk").await.unwrap()),
            ["bk/02", "bk/01", "bk", "bk/00.spoken.md"]
        );
        // `_` is a character of a slug and never a wildcard.
        assert!(store.progress_for_book("a_b").await.unwrap().is_empty());
        assert_eq!(
            paths(store.progress_recent_per_rendition().await.unwrap()),
            ["bk-2/01", "aXb/01", "bk/02", "bk/00.spoken.md"]
        );
    }

    #[tokio::test]
    async fn a_library_change_needs_the_current_revision() {
        let store = Fixture::new().await;
        let initial = store.library_get().await.unwrap();
        let create = |id: &str, parent: Option<&str>| Operation::Create {
            id: id.into(),
            name: id.into(),
            parent: parent.map(Into::into),
        };
        let mut plan = Change {
            revision: initial.revision,
            operations: vec![create("shelf", None), create("corner", Some("shelf"))],
            dry_run: true,
            undo_revision: None,
        };
        let preview = store.library_change(&plan).await.unwrap();
        assert_eq!(preview.revision, initial.revision + 1);
        assert_eq!(store.library_get().await.unwrap(), initial);

        plan.dry_run = false;
        let other = store.reopen().await;
        let (first, second) =
            tokio::join!(store.library_change(&plan), other.library_change(&plan));
        assert_eq!(usize::from(first.is_ok()) + usize::from(second.is_ok()), 1);
        assert_eq!(other.library_get().await.unwrap(), preview);

        let undo = Change {
            revision: preview.revision,
            operations: vec![],
            dry_run: false,
            undo_revision: Some(initial.revision),
        };
        let restored = other.library_change(&undo).await.unwrap();
        assert_eq!(restored.directories, initial.directories);
        assert_eq!(restored.placements, initial.placements);
        assert_eq!(restored.revision, preview.revision + 1);
        assert_eq!(
            store.library_change(&undo).await.unwrap_err(),
            LibraryError::Conflict
        );
    }
}
