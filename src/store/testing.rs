//! A store in a directory of its own, and short ways to fill it.

use std::ops::Deref;

use super::bodies::Body;
use super::content::ContentStore;
use super::migrate::script_of;
use super::model::ChapterRecord;
use super::publish::{BookRow, Changes, ChapterRow, Target};
use super::scripts;
use super::sqlite::SqliteStore;
use crate::content::narration::NarrationStore;

pub struct Fixture {
    store: SqliteStore,
    dir: tempfile::TempDir,
}

impl Deref for Fixture {
    type Target = SqliteStore;
    fn deref(&self) -> &SqliteStore {
        &self.store
    }
}

/// An English text chapter that says `text`.
pub fn chapter(book: &str, path: &str, content_hash: &str, text: &str) -> ChapterRecord {
    ChapterRecord {
        book_slug: book.into(),
        rendition: "text".into(),
        lang: "en".into(),
        rel_path: path.into(),
        file_type: "markdown".into(),
        html: Some(format!("<p>{text}</p>")),
        markdown: Some(text.into()),
        asset_hash: None,
        audio_hash: None,
        marks_hash: None,
        content_hash: content_hash.into(),
        render_version: 1,
        audio_voice: None,
        speech_hash: None,
    }
}

impl Fixture {
    pub async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let store = SqliteStore::open(dir.path()).await.unwrap();
        Self { store, dir }
    }

    /// The same files as another process would open them.
    pub async fn reopen(&self) -> SqliteStore {
        self.try_reopen().await.unwrap()
    }

    pub async fn try_reopen(&self) -> Result<SqliteStore, String> {
        SqliteStore::open(self.dir.path()).await
    }

    /// Publish `changes` under a new root.
    pub async fn apply(&self, changes: Changes) {
        let lease = self.lease().await.unwrap();
        let seen = self.state().await.unwrap();
        let target = Target {
            root: format!("root-{}", seen.content_epoch + 1),
            text_tree: None,
            audio_tree: None,
        };
        let applied = self.publish(&lease, &seen, &changes, &target).await;
        assert!(applied.unwrap(), "the changes were not applied");
        self.release(lease).await.unwrap();
    }

    /// A book with one English text edition.
    pub async fn book(&self, slug: &str) {
        self.book_with_voice(slug, None).await;
    }

    pub async fn book_with_voice(&self, slug: &str, voice: Option<&str>) {
        self.apply(Changes {
            books: vec![BookRow {
                slug: slug.into(),
                label: slug.into(),
                description: None,
                tags: Vec::new(),
                collection: None,
                author: None,
                cover_hash: None,
                backdrop_hash: None,
                card_backdrop_hash: None,
                default_rendition: "text".into(),
                subtree_hash: slug.into(),
                pack_hash: None,
                audio_on: true,
            }],
            renditions: vec![(
                slug.into(),
                "text".into(),
                "Text".into(),
                "en".into(),
                voice.map(Into::into),
                true,
                0,
            )],
            editions: vec![(slug.into(), "text".into(), "en".into(), "English".into(), 0)],
            ..Default::default()
        })
        .await;
    }

    /// Publish a chapter, and return it as it is stored.
    pub async fn chapter(&self, row: &ChapterRecord) -> ChapterRecord {
        let body = Body::new(row.html.clone(), row.markdown.clone());
        let hash = self.put_body(&body).await.unwrap();
        let source = row.markdown.as_deref().unwrap_or_default();
        let script = script_of(&row.rendition, &row.lang, source, &NarrationStore::empty());
        let speech_hash = match script {
            Some(script) => Some(scripts::write(self.scripts(), script).await.unwrap()),
            None => None,
        };
        self.apply(Changes {
            chapters: vec![ChapterRow {
                book_slug: row.book_slug.clone(),
                rendition: row.rendition.clone(),
                lang: row.lang.clone(),
                rel_path: row.rel_path.clone(),
                file_type: row.file_type.clone(),
                content_hash: row.content_hash.clone(),
                render_version: row.render_version,
                body_hash: Some(hash),
                html_bytes: row.html.as_ref().map(|html| html.len() as i64),
                asset_hash: None,
                speech_hash,
            }],
            ..Default::default()
        })
        .await;
        let key = (&row.book_slug, &row.rendition, &row.lang, &row.rel_path);
        let stored = self.get_chapter(key.0, key.1, key.2, key.3).await;
        stored.unwrap().unwrap()
    }

    /// An English text chapter as it is stored.
    pub async fn row(&self, book: &str, path: &str) -> ChapterRecord {
        let row = self.get_chapter(book, "text", "en", path).await;
        row.unwrap().unwrap()
    }

    pub async fn sql(&self, sql: &'static str) {
        let done = sqlx::raw_sql(sql).execute(self.db().pool()).await;
        done.unwrap();
    }

    /// Let every claimed job be claimed again.
    pub async fn end_leases(&self) {
        sqlx::raw_sql("UPDATE speech_jobs SET lease_until = 1")
            .execute(self.db().pool())
            .await
            .unwrap();
    }

    pub async fn set_priority(&self, path: &str, priority: i64) {
        sqlx::query("UPDATE speech_jobs SET priority = ?2 WHERE rel_path = ?1")
            .bind(path)
            .bind(priority)
            .execute(self.db().pool())
            .await
            .unwrap();
    }

    /// Build the pack of every book, as an import does.
    pub async fn pack_books(&self) {
        self.pack_all().await.unwrap();
        self.apply(Changes::default()).await;
    }

    /// Give a chapter finished audio, whatever its settings ask for.
    pub async fn bake(&self, book: &str, path: &str, voice: &str) {
        sqlx::query(
            "UPDATE chapters SET audio_hash = 'baked-audio', marks_hash = 'baked-marks',
                 audio_voice = ?3, audio_speech_hash = speech_hash
             WHERE book_slug = ?1 AND rel_path = ?2",
        )
        .bind(book)
        .bind(path)
        .bind(voice)
        .execute(self.db().pool())
        .await
        .unwrap();
    }

    /// Set the narration settings of a book's text.
    pub async fn configure(&self, book: &str, config: &str) {
        let config = serde_json::from_str(config).unwrap();
        self.set_speech_scope(Some(book), Some("text"), None, &config)
            .await
            .unwrap();
    }

    /// Register objects by name only.
    pub async fn registered(&self, names: &[&str]) {
        for name in names {
            self.upsert_asset(name, "audio/x-caf", 1).await.unwrap();
        }
    }

    /// Stop between the two halves of a collection that takes every object.
    pub async fn condemn_assets(&self) {
        sqlx::raw_sql("UPDATE assets SET condemned_at = 1")
            .execute(self.db().pool())
            .await
            .unwrap();
    }

    /// Make every object old enough for collection.
    pub async fn age_assets(&self) {
        sqlx::raw_sql("UPDATE assets SET touched_at = 0")
            .execute(self.db().pool())
            .await
            .unwrap();
    }
}
