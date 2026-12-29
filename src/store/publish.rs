//! Publishing: one publisher at a time holds a lease, writes the objects, and
//! then changes all rows in one batch. Readers see the old library or the new
//! one. If the batch cannot apply, nothing changes.

use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::json;

use super::db::{Statement, lists, statement};
use super::files::try_lock;
use super::jobs::enqueue_rows;
use super::model::ChapterState;
use super::sqlite::{ServerState, SqliteStore, now_millis, random_token};

/// A lease ends by itself this long after its last renewal, so a publisher that
/// was killed does not lock out the next one.
const LEASE: Duration = Duration::from_secs(120);
const RENEW: Duration = Duration::from_secs(30);

/// (book, rendition, lang, path)
pub type ChapterKey = (String, String, String, String);

/// (book, kind, label, default language, voice, manifest, order)
pub type RenditionRow = (String, String, String, String, Option<String>, bool, i32);

#[derive(Clone, Debug, Serialize)]
pub struct BookRow {
    pub slug: String,
    pub label: String,
    pub description: Option<String>,
    pub tags: Vec<String>,
    pub collection: Option<String>,
    pub author: Option<String>,
    pub cover_hash: Option<String>,
    pub backdrop_hash: Option<String>,
    pub card_backdrop_hash: Option<String>,
    pub default_rendition: String,
    pub subtree_hash: String,
    /// The pack of its texts, or `None` to keep the one it has.
    pub pack_hash: Option<String>,
    /// For a book that is new. The switch of any other stays as it is.
    pub audio_on: bool,
}

/// A chapter without its audio, which the store keeps or drops itself. The
/// short names keep a list of all chapters within one parameter.
#[derive(Clone, Debug, Serialize)]
pub struct ChapterRow {
    #[serde(rename = "b")]
    pub book_slug: String,
    #[serde(rename = "r")]
    pub rendition: String,
    #[serde(rename = "l")]
    pub lang: String,
    #[serde(rename = "p")]
    pub rel_path: String,
    #[serde(rename = "t")]
    pub file_type: String,
    #[serde(rename = "c")]
    pub content_hash: String,
    #[serde(rename = "v")]
    pub render_version: i32,
    #[serde(rename = "y")]
    pub body_hash: Option<String>,
    #[serde(rename = "n")]
    pub html_bytes: Option<i64>,
    #[serde(rename = "a")]
    pub asset_hash: Option<String>,
    #[serde(rename = "s")]
    pub speech_hash: Option<String>,
}

/// Everything that one publish changes.
#[derive(Default)]
pub struct Changes {
    pub books: Vec<BookRow>,
    pub renditions: Vec<RenditionRow>,
    /// (book, rendition, language, label, order)
    pub editions: Vec<(String, String, String, String, i32)>,
    pub chapters: Vec<ChapterRow>,
    pub recordings: Vec<(ChapterKey, String, String)>,
    pub documents: Vec<(ChapterKey, std::collections::BTreeMap<String, String>)>,
    pub drop_books: Vec<String>,
    pub drop_renditions: Vec<(String, String)>,
    pub drop_editions: Vec<(String, String, String)>,
    pub drop_chapters: Vec<ChapterKey>,
    /// (book, rendition, language, path, script), for a chapter whose text is
    /// the same.
    pub scripts: Vec<(String, String, String, String, Option<String>)>,
    /// (book, rendition or "", JSON)
    pub policies: Vec<(String, String, String)>,
    /// (book, rendition, language, path, profile)
    pub drop_variants: Vec<(String, String, String, String, String)>,
    /// (book, rendition, language, path, audio hash)
    pub clear_audio: Vec<(String, String, String, String, String)>,
    /// As `clear_audio`, for audio that plays until it is made again.
    pub remake_audio: Vec<(String, String, String, String, String)>,
    /// The jobs for chapters whose default voice changes; see
    /// [`SqliteStore::revoice`].
    pub revoiced: Vec<serde_json::Value>,
}

/// The state that a publish leads to.
pub struct Target {
    pub root: String,
    pub text_tree: Option<String>,
    pub audio_tree: Option<String>,
}

/// The right to publish. It is renewed while this value exists.
///
/// The lease in the database ends when a publisher is suspended for too long,
/// and then its successor may write an object again that the first one is about
/// to delete. So a publisher also locks the store's directory. That lock is the
/// one that makes deleting safe; the lease is for a store without files.
pub struct Lease {
    token: String,
    _lock: Option<std::fs::File>,
    renewal: tokio::task::JoinHandle<()>,
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.renewal.abort();
    }
}

fn each<T: Serialize>(rows: &[T]) -> Vec<String> {
    lists(rows.iter().map(|row| json!(row)))
}

impl Changes {
    /// Every object that the new rows refer to.
    fn hashes(&self, target: &Target) -> Vec<String> {
        let books = self.books.iter().flat_map(|book| {
            [
                &book.cover_hash,
                &book.backdrop_hash,
                &book.card_backdrop_hash,
                &book.pack_hash,
            ]
        });
        let chapters = self
            .chapters
            .iter()
            .flat_map(|chapter| [&chapter.body_hash, &chapter.asset_hash]);
        books
            .chain(chapters)
            .chain([&target.text_tree, &target.audio_tree])
            .flatten()
            .chain(
                self.recordings
                    .iter()
                    .flat_map(|(_, audio, marks)| [audio, marks]),
            )
            .chain(self.documents.iter().flat_map(|(_, refs)| refs.values()))
            .cloned()
            .collect()
    }

    fn statements(&self, now: i64, revision: i64) -> Vec<Statement> {
        let mut changed: Vec<&str> = self
            .chapters
            .iter()
            .map(|chapter| &chapter.book_slug)
            .chain(self.scripts.iter().map(|(book, ..)| book))
            .map(String::as_str)
            .collect();
        changed.sort_unstable();
        changed.dedup();
        let mut all = Vec::new();
        let mut send = |name, lists: Vec<String>| {
            all.extend(lists.into_iter().map(|list| statement(name).bind(list)));
        };
        send("publish_drop_books", each(&self.drop_books));
        send("publish_drop_renditions", each(&self.drop_renditions));
        send("publish_drop_editions", each(&self.drop_editions));
        send("publish_drop_chapters", each(&self.drop_chapters));
        for list in each(&self.books) {
            all.push(statement("publish_books").bind(list).bind(now));
        }
        let mut send = |name, lists: Vec<String>| {
            all.extend(lists.into_iter().map(|list| statement(name).bind(list)));
        };
        send("publish_renditions", each(&self.renditions));
        send("publish_editions", each(&self.editions));
        send("publish_chapters", each(&self.chapters));
        send("publish_documents", each(&self.documents));
        send("publish_scripts", each(&self.scripts));
        send("publish_drop_stale_jobs", each(&changed));
        send("publish_policies", each(&self.policies));
        send("publish_drop_variants", each(&self.drop_variants));
        send("publish_clear_audio", each(&self.clear_audio));
        send("publish_remake_audio", each(&self.remake_audio));
        send("publish_recordings", each(&self.recordings));
        send("publish_cancel_recorded", each(&self.recordings));
        all.push(statement("publish_drop_policies"));
        all.extend(enqueue_rows(self.revoiced.clone(), revision, true));
        all
    }
}

impl SqliteStore {
    /// Wait for the right to publish. A publisher that was killed holds it for
    /// at most [`LEASE`].
    pub async fn lease(&self) -> Result<Lease, String> {
        let started = Instant::now();
        loop {
            if let Some(lock) = try_lock(self.db.dir())? {
                return self.database_lease(started, Some(lock)).await;
            }
            wait(started).await?;
        }
    }

    async fn database_lease(
        &self,
        started: Instant,
        lock: Option<std::fs::File>,
    ) -> Result<Lease, String> {
        let token = random_token()?;
        while !self.try_lease(&token).await? {
            wait(started).await?;
        }
        let (store, held) = (self.clone(), token.clone());
        let renewal = tokio::spawn(async move {
            loop {
                tokio::time::sleep(RENEW).await;
                let renew = statement("publish_renew").bind(&held).bind(lease_end());
                if let Err(error) = store.db.execute(renew).await {
                    tracing::warn!(%error, "publish lease was not renewed");
                }
            }
        });
        Ok(Lease {
            token,
            _lock: lock,
            renewal,
        })
    }

    async fn try_lease(&self, token: &str) -> Result<bool, String> {
        let lease = statement("publish_lease")
            .bind(token)
            .bind(lease_end())
            .bind(now_millis());
        Ok(self.db.execute(lease).await? == 1)
    }

    pub async fn release(&self, lease: Lease) -> Result<(), String> {
        let release = statement("publish_release").bind(&lease.token);
        self.db.execute(release).await.map(|_| ())
    }

    /// Apply `changes`, which were computed from the rows at `seen`. `false`
    /// means that nothing was applied: the library or a narration setting
    /// changed since, the lease was lost, or an object is not registered.
    pub async fn publish(
        &self,
        lease: &Lease,
        seen: &ServerState,
        changes: &Changes,
        target: &Target,
    ) -> Result<bool, String> {
        let now = now_millis();
        let mut hashes = lists(changes.hashes(target).iter().map(|hash| json!(hash))).into_iter();
        let mut batch = vec![
            statement("publish_fence")
                .bind(&seen.root_hash)
                .bind(&lease.token)
                .bind(seen.policy_revision)
                .bind(hashes.next().unwrap_or_else(|| "[]".into())),
        ];
        batch.extend(hashes.map(|list| statement("publish_fence_more").bind(list)));
        batch.extend(changes.statements(now, seen.policy_revision));
        batch.push(
            statement("publish_move")
                .bind(&target.root)
                .bind(now)
                .bind(&target.text_tree)
                .bind(&target.audio_tree)
                .bind(!changes.policies.is_empty()),
        );
        Ok(self.db.batch(batch).await?.last() == Some(&1))
    }

    /// Whether the lease is still this publisher's.
    pub async fn holds(&self, lease: &Lease) -> Result<bool, String> {
        Ok(self.state().await?.publish_token.as_ref() == Some(&lease.token))
    }

    /// Delete the objects that nothing has referred to for `grace`. A row is
    /// condemned first, which stops new references to it; then the object goes,
    /// then the row. After a crash the next run finishes the condemned rows.
    pub async fn collect_garbage(&self, lease: &Lease, grace: Duration) -> Result<usize, String> {
        let now = now_millis();
        let grace = i64::try_from(grace.as_millis()).unwrap_or(i64::MAX);
        let condemn = statement("gc_condemn")
            .bind(now)
            .bind(now.saturating_sub(grace))
            .bind(&lease.token);
        self.db.execute(condemn).await?;
        self.finish_garbage(lease).await
    }

    /// Delete what is condemned, also by a run that stopped before the end.
    pub async fn finish_garbage(&self, lease: &Lease) -> Result<usize, String> {
        let condemned: Vec<(String,)> = self.db.rows(statement("gc_pending")).await?;
        for (hash,) in &condemned {
            // Another publisher may have finished this row, and the object may
            // have been written again since.
            if !self.holds(lease).await? {
                return Err("another publish took over".into());
            }
            self.files.delete(hash).await?;
        }
        for list in each(&condemned.iter().map(|(hash,)| hash).collect::<Vec<_>>()) {
            self.db.execute(statement("gc_finish").bind(list)).await?;
        }
        if let Err(error) = self.files.sweep() {
            tracing::warn!(%error, "unfinished objects were not removed");
        }
        Ok(condemned.len())
    }

    // ── What a publish compares the corpus with ──────────────────────────────

    pub async fn chapter_states(&self) -> Result<Vec<ChapterState>, String> {
        self.db.rows(statement("chapter_states")).await
    }

    pub async fn book_keys(&self) -> Result<Vec<String>, String> {
        let rows: Vec<(String,)> = self.db.rows(statement("publish_book_keys")).await?;
        Ok(rows.into_iter().map(|(slug,)| slug).collect())
    }

    pub async fn rendition_keys(&self) -> Result<Vec<(String, String)>, String> {
        self.db.rows(statement("publish_rendition_keys")).await
    }

    pub async fn edition_keys(&self) -> Result<Vec<(String, String, String)>, String> {
        self.db.rows(statement("publish_edition_keys")).await
    }
}

async fn wait(started: Instant) -> Result<(), String> {
    if started.elapsed() > LEASE + RENEW {
        return Err("another publish is running".into());
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    Ok(())
}

fn lease_end() -> i64 {
    now_millis() + i64::try_from(LEASE.as_millis()).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use super::super::content::{BlobStore, ContentStore};
    use super::super::testing::{Fixture, chapter};
    use super::*;

    const HOUR: Duration = Duration::from_secs(3600);

    fn target(root: &str) -> Target {
        Target {
            root: root.into(),
            text_tree: None,
            audio_tree: None,
        }
    }

    fn book(slug: &str, cover: Option<&str>) -> BookRow {
        BookRow {
            slug: slug.into(),
            label: slug.into(),
            description: None,
            tags: vec!["field-notes".into()],
            collection: None,
            author: None,
            cover_hash: cover.map(Into::into),
            backdrop_hash: None,
            card_backdrop_hash: None,
            default_rendition: "text".into(),
            subtree_hash: slug.into(),
            pack_hash: None,
            audio_on: true,
        }
    }

    fn with_book(slug: &str, cover: Option<&str>) -> Changes {
        Changes {
            books: vec![book(slug, cover)],
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn a_publish_applies_everything_and_moves_the_epoch() {
        let store = Fixture::new().await;
        let lease = store.lease().await.unwrap();
        let seen = store.state().await.unwrap();
        let cover = store.put_blob(vec![1], "image/png").await.unwrap();
        let changes = with_book("tide", Some(&cover));
        assert!(
            store
                .publish(&lease, &seen, &changes, &target("r1"))
                .await
                .unwrap()
        );
        assert_eq!(
            store.manifest_root().await.unwrap().as_deref(),
            Some("r1.1")
        );
        let books = store.list_books().await.unwrap();
        assert_eq!(books[0].tags, ["field-notes"]);
        assert!(books[0].created_at > 0 && books[0].created_at == books[0].updated_at);
        // The same root again is another deploy.
        let seen = store.state().await.unwrap();
        let none = Changes::default();
        assert!(
            store
                .publish(&lease, &seen, &none, &target("r1"))
                .await
                .unwrap()
        );
        assert_eq!(
            store.manifest_root().await.unwrap().as_deref(),
            Some("r1.2")
        );
    }

    #[tokio::test]
    async fn a_book_is_updated_only_when_its_subtree_changes() {
        let store = Fixture::new().await;
        let publish = async |changes: Changes| {
            let lease = store.lease().await.unwrap();
            let seen = store.state().await.unwrap();
            tokio::time::sleep(Duration::from_millis(3)).await;
            assert!(
                store
                    .publish(&lease, &seen, &changes, &target("r"))
                    .await
                    .unwrap()
            );
            store.release(lease).await.unwrap();
            let book = store.list_books().await.unwrap().remove(0);
            (book.created_at, book.updated_at)
        };
        let first = publish(with_book("tide", None)).await;
        assert_eq!(publish(with_book("tide", None)).await, first);
        let mut changed = with_book("tide", None);
        changed.books[0].subtree_hash = "other".into();
        let moved = publish(changed).await;
        assert!(moved.0 == first.0 && moved.1 > first.1);
    }

    #[tokio::test]
    async fn nothing_is_applied_when_the_fence_does_not_hold() {
        let store = Fixture::new().await;
        store.book("tide").await;
        let lease = store.lease().await.unwrap();
        let seen = store.state().await.unwrap();
        let refused = async |lease: &Lease, seen: &ServerState, changes: &Changes| {
            let applied = store.publish(lease, seen, changes, &target("new")).await;
            assert!(!applied.unwrap());
            assert_eq!(store.book_keys().await.unwrap(), ["tide"]);
            let now = store.state().await.unwrap();
            assert_ne!(now.root_hash.as_deref(), Some("new"));
        };
        let mut changes = with_book("ebb", None);
        changes.drop_books = vec!["tide".into()];
        // Another root, and another narration policy, than the ones seen.
        for (root, revision) in [
            (Some("other".into()), seen.policy_revision),
            (seen.root_hash.clone(), seen.policy_revision + 1),
        ] {
            let moved = ServerState {
                root_hash: root,
                policy_revision: revision,
                ..seen.clone()
            };
            refused(&lease, &moved, &changes).await;
        }
        // An object that was never registered.
        let mut absent = with_book("ebb", Some("absent"));
        absent.drop_books = vec!["tide".into()];
        refused(&lease, &seen, &absent).await;
        // A lease that ended and was taken by another publisher.
        sqlx::raw_sql("UPDATE server_state SET publish_until = 0")
            .execute(store.db().pool())
            .await
            .unwrap();
        let other = store.database_lease(Instant::now(), None).await.unwrap();
        assert!(!store.holds(&lease).await.unwrap());
        refused(&lease, &seen, &changes).await;
        assert!(
            store
                .publish(&other, &seen, &changes, &target("new"))
                .await
                .unwrap()
        );
        assert_eq!(store.book_keys().await.unwrap(), ["ebb"]);
    }

    #[tokio::test]
    async fn an_error_in_the_batch_leaves_the_old_library() {
        let store = Fixture::new().await;
        store.book("tide").await;
        let lease = store.lease().await.unwrap();
        let seen = store.state().await.unwrap();
        let mut changes = with_book("ebb", None);
        changes.drop_books = vec!["tide".into()];
        // An edition of a rendition that does not exist breaks a foreign key.
        changes.editions = vec![("ebb".into(), "audio".into(), "en".into(), "E".into(), 0)];
        let failed = store.publish(&lease, &seen, &changes, &target("new")).await;
        assert!(failed.is_err());
        assert_eq!(store.book_keys().await.unwrap(), ["tide"]);
        assert_eq!(store.state().await.unwrap(), seen);
    }

    #[tokio::test]
    async fn only_one_publisher_holds_the_lease() {
        let store = Fixture::new().await;
        let other = store.reopen().await;
        let lease = store.lease().await.unwrap();
        assert!(!other.try_lease("other").await.unwrap());
        store.release(lease).await.unwrap();
        assert!(other.try_lease("other").await.unwrap());
    }

    #[tokio::test]
    async fn a_suspended_publisher_has_no_successor() {
        let store = Fixture::new().await;
        let lease = store.lease().await.unwrap();
        // It was not renewed for so long that another publisher could take it.
        sqlx::raw_sql("UPDATE server_state SET publish_until = 0")
            .execute(store.db().pool())
            .await
            .unwrap();
        let other = store.reopen().await;
        let successor = tokio::spawn(async move { other.lease().await });
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert!(!successor.is_finished());
        assert!(store.holds(&lease).await.unwrap());
        store.release(lease).await.unwrap();
        assert!(successor.await.unwrap().is_ok());
    }

    #[tokio::test]
    async fn garbage_is_collected_after_its_grace_period() {
        let store = Fixture::new().await;
        store.book("tide").await;
        store.chapter(&chapter("tide", "01.md", "h", "words")).await;
        let hash = store.put_blob(vec![7], "audio/x-caf").await.unwrap();
        let lease = store.lease().await.unwrap();
        assert_eq!(store.collect_garbage(&lease, HOUR).await.unwrap(), 0);
        assert!(store.get_asset(&hash).await.unwrap().is_some());
        // Older than the grace period now, like every other object.
        store.age_assets().await;
        assert_eq!(store.collect_garbage(&lease, HOUR).await.unwrap(), 1);
        assert!(store.get_asset(&hash).await.unwrap().is_none());
        assert!(store.files().get(&hash).await.is_err());
        // The body of the chapter is still referred to.
        let row = store.get_chapter("tide", "text", "en", "01.md").await;
        assert_eq!(row.unwrap().unwrap().markdown.as_deref(), Some("words"));
        // Without the lease nothing is condemned.
        let hash = store.put_blob(vec![8], "audio/x-caf").await.unwrap();
        store.age_assets().await;
        store.release(lease).await.unwrap();
        let lost = Lease {
            token: "lost".into(),
            _lock: None,
            renewal: tokio::spawn(async {}),
        };
        assert_eq!(store.collect_garbage(&lost, HOUR).await.unwrap(), 0);
        assert!(store.get_asset(&hash).await.unwrap().is_some());
    }

    #[tokio::test]
    async fn a_condemned_object_is_written_again_only_after_it_is_gone() {
        let store = Fixture::new().await;
        let hash = store.put_blob(vec![7], "image/png").await.unwrap();
        // A collection that stopped after it condemned the row.
        sqlx::raw_sql("UPDATE assets SET condemned_at = 1")
            .execute(store.db().pool())
            .await
            .unwrap();
        let lease = store.lease().await.unwrap();
        let seen = store.state().await.unwrap();
        let changes = with_book("tide", Some(&hash));
        assert!(
            !store
                .publish(&lease, &seen, &changes, &target("r"))
                .await
                .unwrap()
        );
        let writer = store.reopen().await;
        let writing = tokio::spawn(async move { writer.put_blob(vec![7], "image/png").await });
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert!(!writing.is_finished());
        assert_eq!(store.collect_garbage(&lease, HOUR).await.unwrap(), 1);
        assert_eq!(writing.await.unwrap().unwrap(), hash);
        assert_eq!(store.files().get(&hash).await.unwrap(), [7]);
        assert!(
            store
                .publish(&lease, &seen, &changes, &target("r"))
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn new_text_drops_audio_and_a_new_rendering_keeps_it() {
        let store = Fixture::new().await;
        store.book("tide").await;
        let mut row = chapter("tide", "01.md", "one", "one");
        store.chapter(&row).await;
        store.bake("tide", "01.md", "voice").await;
        row.render_version = 2;
        store.chapter(&row).await;
        let audio = async || {
            let row = store.get_chapter("tide", "text", "en", "01.md").await;
            let row = row.unwrap().unwrap();
            (row.audio_hash, row.marks_hash, row.audio_voice)
        };
        assert!(audio().await.0.is_some());
        // So does an edit after which the chapter says the same.
        row.content_hash = "one, but bold".into();
        row.markdown = Some("**one**".into());
        store.chapter(&row).await;
        assert!(audio().await.0.is_some());
        row.content_hash = "two".into();
        row.markdown = Some("two".into());
        store.chapter(&row).await;
        assert_eq!(audio().await, (None, None, None));
    }

    #[tokio::test]
    async fn a_dropped_book_takes_everything_of_it_along() {
        let store = Fixture::new().await;
        for slug in ["tide", "ebb"] {
            store.book(slug).await;
            for path in ["01.md", "02.md"] {
                store.chapter(&chapter(slug, path, "h", "words")).await;
            }
            store.configure(slug, r#"{"bitrate_kbps":128}"#).await;
        }
        assert_eq!(store.queue_missing(None).await.unwrap(), 4);
        store
            .apply(Changes {
                drop_chapters: vec![("tide".into(), "text".into(), "en".into(), "01.md".into())],
                drop_books: vec!["ebb".into()],
                ..Default::default()
            })
            .await;
        let job = store.claim_job(false).await.unwrap().unwrap();
        assert_eq!((&*job.book_slug, &*job.rel_path), ("tide", "02.md"));
        assert!(store.claim_job(false).await.unwrap().is_none());
        assert_eq!(store.chapter_states().await.unwrap().len(), 1);
        let config = |slug| store.speech_config(slug, "text");
        assert_ne!(config("tide").await.unwrap(), Default::default());
        assert_eq!(config("ebb").await.unwrap(), Default::default());
        assert!(store.db().check().await.unwrap().is_empty());
    }
}
