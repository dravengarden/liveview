//! Backend-neutral storage records shared by the server, sync pipeline, and
//! concrete adapters. SQLx can decode these records, but their ownership and
//! semantics do not belong to the database.

use serde::Serialize;

#[derive(sqlx::FromRow)]
pub struct DocumentResource {
    pub book_slug: String,
    pub rendition: String,
    pub lang: String,
    pub rel_path: String,
    pub name: String,
    pub hash: String,
    pub bytes: i64,
    pub mime: String,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct ChapterRecord {
    pub book_slug: String,
    pub rendition: String,
    pub lang: String,
    pub rel_path: String,
    // Selected with the row; read by tests and Debug output only.
    #[allow(dead_code)]
    pub file_type: String,
    /// Read from the chapter's body object, not from its row.
    #[sqlx(default)]
    pub html: Option<String>,
    #[sqlx(default)]
    pub markdown: Option<String>,
    pub asset_hash: Option<String>,
    pub audio_hash: Option<String>,
    pub marks_hash: Option<String>,
    pub content_hash: String,
    // As `file_type`.
    #[allow(dead_code)]
    pub render_version: i32,
    /// Voice `audio_hash`/`marks_hash` were synthesized with; `None` when
    /// unknown (baked before this was recorded) or when there is no audio.
    // As `file_type`.
    #[allow(dead_code)]
    pub audio_voice: Option<String>,
    /// The script of the narration. `None` when nothing is spoken, and in the
    /// preview, which keeps no scripts.
    pub speech_hash: Option<String>,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct AssetRecord {
    // Selected with the row; read by tests and Debug output only.
    #[allow(dead_code)]
    pub content_hash: String,
    pub mime: String,
    // Selected with the row; read by tests and Debug output only.
    #[allow(dead_code)]
    pub size: i64,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct LegacyAudioAsset {
    pub content_hash: String,
    pub size: i64,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct BookRecord {
    pub slug: String,
    pub label: String,
    pub description: Option<String>,
    #[sqlx(json)]
    pub tags: Vec<String>,
    pub collection: Option<String>,
    pub author: Option<String>,
    pub cover_hash: Option<String>,
    pub backdrop_hash: Option<String>,
    pub card_backdrop_hash: Option<String>,
    pub default_rendition: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct RenditionRecord {
    pub kind: String,
    pub label: String,
    pub default_lang: String,
    pub voice: Option<String>,
    pub manifest: bool,
    // Selected with the row; read by tests and Debug output only.
    #[allow(dead_code)]
    pub ord: i32,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct EditionRecord {
    pub lang: String,
    pub label: String,
    // Selected with the row; read by tests and Debug output only.
    #[allow(dead_code)]
    pub ord: i32,
}

/// A synthesized audio + marks pair to record on a chapter, with the script and
/// voice it was synthesized from (the write is conditional on both;
/// see `ContentStore::set_chapter_audio`).
pub struct AudioBake<'a> {
    pub book_slug: &'a str,
    pub rendition: &'a str,
    pub lang: &'a str,
    pub rel_path: &'a str,
    pub speech_hash: &'a str,
    pub voice: &'a str,
    pub audio_hash: &'a str,
    pub marks_hash: &'a str,
}

/// The reconcile-relevant state of one chapter row — everything `liveview
/// sync` needs to decide whether a leaf is already applied, without loading
/// rendered HTML or markdown.
#[derive(Clone, Debug, sqlx::FromRow)]
pub struct ChapterState {
    pub book_slug: String,
    pub rendition: String,
    pub lang: String,
    pub rel_path: String,
    pub content_hash: String,
    pub render_version: i32,
    pub body_hash: Option<String>,
    pub asset_hash: Option<String>,
    pub audio_hash: Option<String>,
    pub marks_hash: Option<String>,
    pub speech_hash: Option<String>,
    /// The row names no registered body or asset, so it has to be written again.
    pub content_missing: bool,
    /// The row references an audio or marks blob with no `assets` entry — the
    /// blob was lost, so the bake must be dropped and re-queued.
    pub audio_dangling: bool,
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct AudioRollup {
    pub book_slug: Option<String>,
    pub done: i64,
    pub total: i64,
    pub failed: i64,
    pub pending: i64,
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct ManifestChapter {
    pub rendition: String,
    pub lang: String,
    pub rel_path: String,
    pub content_hash: String,
    pub file_type: String,
    pub audio_hash: Option<String>,
    pub marks_hash: Option<String>,
    pub audio_size: Option<i64>,
    pub audio_mime: Option<String>,
    pub marks_mime: Option<String>,
    pub marks_size: Option<i64>,
    pub asset_hash: Option<String>,
    pub asset_size: Option<i64>,
    pub status: Option<String>,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct DagChapter {
    pub book_slug: String,
    pub rendition: String,
    pub lang: String,
    pub rel_path: String,
    pub content_hash: String,
    pub render_version: i32,
    pub file_type: String,
    pub html_bytes: Option<i64>,
    pub audio_hash: Option<String>,
    pub audio_size: Option<i64>,
    pub marks_hash: Option<String>,
    pub marks_mime: Option<String>,
    pub marks_size: Option<i64>,
    pub asset_hash: Option<String>,
    pub asset_size: Option<i64>,
    /// Of the rendition; its narration script stands in for a missing one.
    pub default_lang: Option<String>,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct DagArtwork {
    pub book_slug: String,
    pub cover_hash: Option<String>,
    pub cover_size: Option<i64>,
    pub backdrop_hash: Option<String>,
    pub backdrop_size: Option<i64>,
    pub card_backdrop_hash: Option<String>,
    pub card_backdrop_size: Option<i64>,
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct ProgressEntry {
    pub path: String,
    pub scroll: f64,
    pub updated_at: i64,
}
