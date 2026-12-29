//! The content seam: `ContentStore` + `BlobStore` traits so the reader's HTTP
//! handlers run over ANY backend.
//!
//! Two adapters implement them:
//!   - a SQLite file and plain files (`SqliteStore` / `FileStore`) — the deployed,
//!     pre-rendered server, which never reads the book directory.
//!   - the filesystem (`fs::FsStore`) — `liveview preview`, which renders a
//!     local book on demand with the SAME engines, no `sync`/deploy.
//!
//! Errors are stringified at this boundary because a filesystem backend has no
//! `sqlx::Error` to fabricate. Protocol-critical manifest handlers turn these
//! into explicit 503 responses; optional/fallback paths decide locally whether
//! absence is acceptable.

use async_trait::async_trait;

use crate::config::RenditionKind;
use crate::content::narration::NarrationStore;
use crate::store::model::{
    AssetRecord, AudioBake, AudioRollup, BookRecord, ChapterRecord, DagArtwork, DagChapter,
    EditionRecord, ManifestChapter, ProgressEntry, RenditionRecord,
};
use crate::store::range::{RangeSpec, RangedBlob};
use crate::store::scripts::speech_texts;

/// Catalog structure + chapter/asset access the reader needs. The deployed
/// backend serves rows pre-rendered at `sync` time; the filesystem backend
/// renders on demand. Object-safe (`Arc<dyn ContentStore>`).
#[async_trait]
pub trait ContentStore: Send + Sync {
    async fn has_documents(&self) -> Result<bool, String> {
        Ok(false)
    }
    /// A lookup in the publication index. Never opens either body.
    async fn document_hash(
        &self,
        _book: &str,
        _rendition: &str,
        _lang: &str,
        _path: &str,
        _fallback: &str,
    ) -> Result<Option<String>, String> {
        Ok(None)
    }
    async fn document_resources(
        &self,
        _book: Option<&str>,
    ) -> Result<Vec<super::model::DocumentResource>, String> {
        Ok(Vec::new())
    }
    async fn preparation_status(&self, _paused: Option<bool>) -> Result<serde_json::Value, String> {
        Err("Automatic preparation is unavailable in preview".into())
    }
    async fn speech_policy(
        &self,
        book: &str,
        rendition: &str,
    ) -> Result<crate::speech::SpeechPolicy, String> {
        Ok(crate::speech::SpeechPolicy {
            rendition: self.speech_config(book, rendition).await?,
            ..Default::default()
        })
    }
    async fn set_speech_scope(
        &self,
        _book: Option<&str>,
        _rendition: Option<&str>,
        _chapter: Option<&str>,
        _config: &crate::speech::SpeechConfig,
    ) -> Result<(), String> {
        Err("Speech policy changes are unavailable in preview".into())
    }
    async fn speech_config(
        &self,
        _book: &str,
        _rendition: &str,
    ) -> Result<crate::speech::SpeechConfig, String> {
        Ok(Default::default())
    }
    async fn speech_sources(
        &self,
        _book: &str,
    ) -> Result<Vec<super::speech::SpeechSource>, String> {
        Ok(Vec::new())
    }
    async fn speech_assets(
        &self,
        _book: Option<&str>,
    ) -> Result<Vec<super::speech::SpeechAsset>, String> {
        Ok(Vec::new())
    }
    async fn queue_speech(
        &self,
        _row: &ChapterRecord,
        _recipe: &crate::speech::Recipe,
    ) -> Result<(), String> {
        Err("Voice generation is unavailable in preview".into())
    }
    async fn library_get(&self) -> Result<crate::library::Library, String> {
        Ok(crate::library::Library::default())
    }
    async fn library_change(
        &self,
        _change: &crate::library::Change,
    ) -> Result<crate::library::Library, crate::library::LibraryError> {
        Err(crate::library::LibraryError::Invalid(
            "Organization is unavailable in preview".into(),
        ))
    }
    async fn list_books(&self) -> Result<Vec<BookRecord>, String>;
    async fn list_renditions(&self, book_slug: &str) -> Result<Vec<RenditionRecord>, String>;
    async fn list_editions(
        &self,
        book_slug: &str,
        rendition: &str,
    ) -> Result<Vec<EditionRecord>, String>;

    async fn get_chapter(
        &self,
        book_slug: &str,
        rendition: &str,
        lang: &str,
        rel_path: &str,
    ) -> Result<Option<ChapterRecord>, String>;

    /// Overlay → base fallback: try `lang`, then `default_lang`. Shared default
    /// — both backends only implement the single-lang `get_chapter`.
    async fn get_chapter_fallback(
        &self,
        book_slug: &str,
        rendition: &str,
        lang: &str,
        default_lang: &str,
        rel_path: &str,
    ) -> Result<Option<(ChapterRecord, String)>, String> {
        if let Some(c) = self
            .get_chapter(book_slug, rendition, lang, rel_path)
            .await?
        {
            return Ok(Some((c, lang.to_string())));
        }
        if lang != default_lang
            && let Some(c) = self
                .get_chapter(book_slug, rendition, default_lang, rel_path)
                .await?
        {
            return Ok(Some((c, default_lang.to_string())));
        }
        Ok(None)
    }

    async fn get_asset(&self, content_hash: &str) -> Result<Option<AssetRecord>, String>;

    /// Register an asset's metadata (mime/size) — used by on-demand audio
    /// synthesis when it stores a freshly generated blob.
    async fn upsert_asset(&self, content_hash: &str, mime: &str, size: i64) -> Result<(), String>;

    /// What a voice says for a chapter, one text for each clip; nothing when the
    /// chapter has nothing to say. The deployed store reads the script that a
    /// publish wrote. A backend without scripts has no pre-generated narration
    /// either, so everything but prose is silent there.
    async fn speech_script(&self, row: &ChapterRecord) -> Result<Vec<String>, String> {
        let kind = if RenditionKind::Audio.is(&row.rendition) {
            RenditionKind::Audio
        } else {
            RenditionKind::Text
        };
        let markdown = row.markdown.as_deref().unwrap_or_default();
        let none = NarrationStore::empty();
        Ok(speech_texts(kind, markdown, &row.lang, &none))
    }

    /// The object that holds every text of a book, if there is one.
    async fn book_pack(&self, _book: &str) -> Result<Option<String>, String> {
        Ok(None)
    }

    /// Whether the server makes audio for this book.
    async fn audio_on(&self, _book: &str) -> Result<bool, String> {
        Ok(true)
    }

    /// Switch the audio of a book, beginning with one chapter (rendition,
    /// language, path). `ts` is when the reader chose; an older choice than the
    /// last one changes nothing.
    async fn set_audio(
        &self,
        _book: &str,
        _on: bool,
        _first: Option<super::jobs::ChapterOf<'_>>,
        _ts: Option<i64>,
    ) -> Result<(), String> {
        Err("Audio cannot be switched in preview".into())
    }

    /// The pre-built sidebar forest JSON for a rendition (`"[]"` when absent).
    async fn get_site_tree(&self, rendition: &str) -> Result<Option<String>, String>;

    /// Record lazily-synthesized audio onto a chapter (deployed: persists it;
    /// preview: nothing to persist). Conditional on the chapter still having the
    /// script `bake.speech_hash` and not already carrying audio for `bake.voice`;
    /// `false` means nothing was written and the caller must re-read the row
    /// instead of serving its own (stale or duplicate) result.
    async fn set_chapter_audio(&self, bake: &AudioBake<'_>) -> Result<bool, String>;

    // ── Reading progress + player settings (user state) ──────────────────────
    // Orthogonal to content; the filesystem backend keeps these in memory.
    async fn progress_for_book(&self, slug: &str) -> Result<Vec<ProgressEntry>, String>;
    async fn progress_recent_per_rendition(&self) -> Result<Vec<ProgressEntry>, String>;
    /// LWW upsert keyed on `ts` (client edit time, unix ms; `None` ⇒ `now`).
    /// Returns `true` iff the write was applied (a stale replay losing the
    /// last-write-wins comparison is a no-op → `false`).
    async fn progress_upsert(
        &self,
        path: &str,
        scroll: f64,
        ts: Option<i64>,
    ) -> Result<bool, String>;
    async fn settings_all(&self) -> Result<Vec<(String, String)>, String>;
    /// LWW upsert (see `progress_upsert`); `true` iff applied.
    async fn settings_set(&self, key: &str, value: &str, ts: Option<i64>) -> Result<bool, String>;

    /// Per-book + global audio-generation rollup for the status surface (the Sync
    /// sheet). The filesystem `preview` backend has no queue → empty.
    async fn audio_rollup(&self) -> Result<Vec<AudioRollup>, String>;

    /// The epoch-qualified deploy root alone (no per-book children) — the cheap
    /// change token. `None` before the first sync / on the preview backend.
    async fn manifest_root(&self) -> Result<Option<String>, String>;

    /// One book's content-addressed chapters (audio + assets) for the SW's
    /// Lane-B prefetch + the readiness UX. Empty on the preview backend.
    async fn manifest_chapters(&self, slug: &str) -> Result<Vec<ManifestChapter>, String>;

    /// Every chapter in the corpus (all books) with content/audio/marks/asset
    /// hashes + sizes — the rows behind `/api/dag` (the lv-sync client manifest).
    /// Empty on the preview backend.
    async fn dag_chapters(&self) -> Result<Vec<DagChapter>, String>;

    /// Every book's content-addressed cover/backdrop/card resources for `/api/dag`.
    /// Empty on the preview backend, which has no deployed manifest root.
    async fn dag_artwork(&self) -> Result<Vec<DagArtwork>, String>;
}

/// Content-addressed blob bytes: plain files (deployed) or an in-memory map (preview).
#[async_trait]
pub trait BlobStore: Send + Sync {
    async fn get(&self, key: &str) -> Result<Vec<u8>, String>;
    async fn put_if_absent(&self, key: &str, bytes: Vec<u8>, mime: &str) -> Result<(), String>;

    /// Read one byte range of `key`. Backends with native range reads override
    /// this so a seek does not load the whole object; the default slices a
    /// full read.
    async fn get_range(&self, key: &str, range: RangeSpec) -> Result<RangedBlob, String> {
        Ok(RangedBlob::from_full(self.get(key).await?, range))
    }
}
