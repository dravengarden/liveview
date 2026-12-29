//! The schema of the database file, and how a file of an earlier version gets it.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use futures_util::{StreamExt, stream};
use sqlx::sqlite::SqliteConnection;

use super::bodies::Body;
use super::content::BlobStore;
use super::files::FileStore;
use super::scripts;
use super::sqlite::{OBJECTS, SCRIPTS};
use crate::config::RenditionKind;
use crate::content::narration::NarrationStore;
use crate::speech::{Generation, SpeechConfig};

const SCHEMA: &str = include_str!("sql/schema.sql");
const TO_VERSION_2: &str = include_str!("sql/to-version-2.sql");

/// `PRAGMA user_version` of a file with the current schema.
pub(super) const SCHEMA_VERSION: i64 = 2;

fn say(error: sqlx::Error) -> String {
    error.to_string()
}

/// Bring the file up to date, within the transaction of `file`. `dir` is the
/// store that the file belongs to. A version that this program does not know is
/// an error, and nothing is changed.
pub(super) async fn migrate(file: &mut SqliteConnection, dir: &Path) -> Result<(), String> {
    let version: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut *file)
        .await
        .map_err(say)?;
    match version {
        SCHEMA_VERSION => return Ok(()),
        0 => sqlx::raw_sql(SCHEMA)
            .execute(&mut *file)
            .await
            .map(|_| ())
            .map_err(say)?,
        1 => to_version_2(file, dir).await?,
        _ => {
            return Err(format!(
                "schema version {version}, and this program knows {SCHEMA_VERSION}"
            ));
        }
    }
    sqlx::raw_sql("PRAGMA user_version = 2")
        .execute(file)
        .await
        .map(|_| ())
        .map_err(say)
}

/// A chapter of version 1 that has a text.
#[derive(sqlx::FromRow)]
struct Chapter {
    book_slug: String,
    rendition: String,
    lang: String,
    rel_path: String,
    body_hash: String,
}

/// Version 1 worked out what to say each time, from the chapter and the table
/// `narration`, and knew three queues. Version 2 has a script for each chapter
/// and one queue. Audio and finished voices stay; unfinished work is found again
/// by the server. The next publish builds the packs.
async fn to_version_2(file: &mut SqliteConnection, dir: &Path) -> Result<(), String> {
    tracing::info!("moving the store to schema version 2; this happens once");
    let narration: Vec<(String, String)> = sqlx::query_as("SELECT key, text FROM narration")
        .fetch_all(&mut *file)
        .await
        .map_err(say)?;
    let narration = NarrationStore::from_pairs(narration);
    let chapters: Vec<Chapter> = sqlx::query_as(
        "SELECT book_slug, rendition, lang, rel_path, body_hash FROM chapters
         WHERE file_type = 'markdown' AND body_hash IS NOT NULL",
    )
    .fetch_all(&mut *file)
    .await
    .map_err(say)?;
    let objects = FileStore::open(&dir.join(OBJECTS))?;
    let files = FileStore::open(&dir.join(SCRIPTS))?;
    let mut scripts = stream::iter(chapters)
        .map(|chapter| {
            let (narration, objects, files) = (&narration, &objects, &files);
            async move {
                // Without its text a chapter would look silent, and its finished
                // voices would go. So the file stays as it is until it can be read.
                let bytes = objects.get(&chapter.body_hash).await.map_err(|error| {
                    format!(
                        "the text of {}/{} cannot be read, so the store stays at schema version 1 \
                         ({error}); if the object is lost, run `liveview sync --repair` with the \
                         earlier version",
                        chapter.book_slug, chapter.rel_path
                    )
                })?;
                let source = Body::unpack(&bytes)?.source.unwrap_or_default();
                let script = script_of(&chapter.rendition, &chapter.lang, &source, narration);
                let hash = match script {
                    Some(script) => Some(scripts::write(files, script).await?),
                    None => None,
                };
                Ok::<_, String>((chapter, hash))
            }
        })
        .buffer_unordered(8);
    while let Some(script) = scripts.next().await {
        let (chapter, hash) = script?;
        sqlx::query(
            "UPDATE chapters SET speech_hash = ?5,
                 audio_speech_hash = CASE WHEN audio_hash IS NOT NULL THEN ?5 END
             WHERE book_slug = ?1 AND rendition = ?2 AND lang = ?3 AND rel_path = ?4",
        )
        .bind(&chapter.book_slug)
        .bind(&chapter.rendition)
        .bind(&chapter.lang)
        .bind(&chapter.rel_path)
        .bind(hash)
        .execute(&mut *file)
        .await
        .map_err(say)?;
    }
    settings(file).await?;
    sqlx::raw_sql(TO_VERSION_2)
        .execute(file)
        .await
        .map(|_| ())
        .map_err(say)
}

pub(crate) fn script_of(
    rendition: &str,
    lang: &str,
    source: &str,
    narration: &NarrationStore,
) -> Option<super::bodies::Packed> {
    let kind = RenditionKind::parse(rendition)?;
    scripts::pack(kind, source, lang, narration)
}

/// `generation` becomes the switch of the book: on where audio was prepared
/// without being asked for, by a setting or by the sync.
async fn settings(file: &mut SqliteConnection) -> Result<(), String> {
    let rows: Vec<(String, String, String)> =
        sqlx::query_as("SELECT book_slug, rendition, config FROM speech_policy")
            .fetch_all(&mut *file)
            .await
            .map_err(say)?;
    let mut configs: HashMap<(String, String), SpeechConfig> = HashMap::new();
    for (book, rendition, text) in rows {
        let config = serde_json::from_str(&text).map_err(|error| error.to_string())?;
        configs.insert((book, rendition), config);
    }
    let queued: Vec<(String,)> = sqlx::query_as("SELECT DISTINCT book_slug FROM audio_tasks")
        .fetch_all(&mut *file)
        .await
        .map_err(say)?;
    let queued: HashSet<String> = queued.into_iter().map(|(book,)| book).collect();
    let renditions: Vec<(String, String)> =
        sqlx::query_as("SELECT book_slug, kind FROM renditions")
            .fetch_all(&mut *file)
            .await
            .map_err(say)?;
    let generation = |book: &str, rendition: &str| {
        let config = configs.get(&(book.to_owned(), rendition.to_owned()));
        config.and_then(|config| config.options.generation)
    };
    let on: HashSet<&str> = renditions
        .iter()
        .filter(|(book, kind)| {
            match generation(book, kind)
                .or_else(|| generation(book, ""))
                .or_else(|| generation("", ""))
            {
                Some(Generation::All) => true,
                Some(Generation::OnDemand) => false,
                None => queued.contains(book),
            }
        })
        .map(|(book, _)| book.as_str())
        .collect();
    sqlx::query("UPDATE books SET audio_on = slug IN (SELECT value FROM json_each(?1))")
        .bind(serde_json::json!(on).to_string())
        .execute(&mut *file)
        .await
        .map_err(say)?;
    for ((book, rendition), config) in &configs {
        let text = serde_json::to_string(&config.without_generation())
            .map_err(|error| error.to_string())?;
        sqlx::query("UPDATE speech_policy SET config = ?3 WHERE book_slug = ?1 AND rendition = ?2")
            .bind(book)
            .bind(rendition)
            .bind(text)
            .execute(&mut *file)
            .await
            .map_err(say)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::content::{BlobStore, ContentStore};
    use super::super::testing::{Fixture, chapter};
    use crate::speech::SpeechConfig;

    /// The tables that only version 1 had.
    const VERSION_1: &str = "
        CREATE TABLE audio_tasks (
            book_slug TEXT NOT NULL, rendition TEXT NOT NULL, lang TEXT NOT NULL,
            rel_path TEXT NOT NULL, content_hash TEXT NOT NULL, leaf_kind TEXT NOT NULL,
            voice TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
            PRIMARY KEY (book_slug, rendition, lang, rel_path));
        CREATE TABLE speech_audio (
            book_slug TEXT NOT NULL, rendition TEXT NOT NULL, lang TEXT NOT NULL,
            rel_path TEXT NOT NULL, content_hash TEXT NOT NULL, profile TEXT NOT NULL,
            recipe TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
            priority INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
            audio_hash TEXT, marks_hash TEXT,
            PRIMARY KEY (book_slug, rendition, lang, rel_path, profile));
        CREATE TABLE speech_preparation (book_slug TEXT NOT NULL);
        CREATE TABLE narration (
            key TEXT NOT NULL PRIMARY KEY, kind TEXT NOT NULL, lang TEXT NOT NULL,
            text TEXT NOT NULL);
        DELETE FROM speech_jobs;
        UPDATE chapters SET speech_hash = NULL, audio_speech_hash = NULL;
        UPDATE books SET audio_on = 1, pack_hash = NULL;
        ALTER TABLE books DROP COLUMN audio_set_at;
        PRAGMA user_version = 1;";

    #[tokio::test]
    async fn a_text_that_cannot_be_read_stops_the_migration() {
        let store = Fixture::new().await;
        store.book("tide").await;
        store.chapter(&chapter("tide", "01.md", "h", "Words")).await;
        let body = store.chapter_states().await.unwrap().remove(0).body_hash;
        let body = body.unwrap();
        let old = format!(
            "{VERSION_1}
             INSERT INTO speech_audio (book_slug, rendition, lang, rel_path, content_hash,
                                       profile, recipe, status, audio_hash, marks_hash)
             VALUES ('tide', 'text', 'en', '01.md', 'h', 'one', 'r', 'ready', 'a', 'm');"
        );
        sqlx::raw_sql(sqlx::AssertSqlSafe(old))
            .execute(store.db().pool())
            .await
            .unwrap();
        let bytes = store.files().get(&body).await.unwrap();
        store.files().delete(&body).await.unwrap();
        let error = store.try_reopen().await.err().expect("a refusal");
        assert!(error.contains("tide/01.md"), "{error}");
        let old = "SELECT count(*) FROM speech_audio, pragma_user_version WHERE user_version = 1";
        let kept: i64 = sqlx::query_scalar(old)
            .fetch_one(store.db().pool())
            .await
            .unwrap();
        assert_eq!(kept, 1, "the file is as it was");
        store.files().put_if_absent(&body, bytes, "").await.unwrap();
        let moved = store.reopen().await;
        let voices = moved.speech_assets(None).await.unwrap();
        assert_eq!(voices.len(), 1);
        assert_eq!(voices[0].profile, "one");
    }

    #[tokio::test]
    async fn a_file_of_version_1_moves_in_place() {
        const TABLE: &str = "| a | b |\n|---|---|\n| 1 | 2 |\n";
        let store = Fixture::new().await;
        for book in ["asked", "all", "tasks", "never", "silent"] {
            store.book(book).await;
            store.chapter(&chapter(book, "01.md", "h", "Words")).await;
        }
        store.chapter(&chapter("tasks", "02.md", "h", TABLE)).await;
        store.bake("tasks", "01.md", "voice").await;
        store.configure("asked", r#"{"bitrate_kbps":128}"#).await;
        let (before, state) = (store.chapter_states().await.unwrap(), store.state().await);
        let units = crate::content::spoken::spoken_units(TABLE);
        let key = crate::content::speakable::narration_keys(&units, "en").remove(0);
        let sql = async |sql: &str, values: &[&str]| {
            let mut query = sqlx::query(sqlx::AssertSqlSafe(sql.to_owned()));
            for value in values {
                query = query.bind((*value).to_owned());
            }
            query.execute(store.db().pool()).await.unwrap();
        };
        sqlx::raw_sql(VERSION_1)
            .execute(store.db().pool())
            .await
            .unwrap();
        sql(
            "INSERT INTO narration VALUES (?1, 'table', 'en', 'Two rows')",
            &[&key],
        )
        .await;
        for (book, config) in [
            ("asked", r#"{"generation":"on_demand","bitrate_kbps":128}"#),
            ("all", r#"{"generation":"all"}"#),
            // The setting of a book comes before that of the library.
            ("silent", r#"{"generation":"on_demand"}"#),
        ] {
            sql(
                "INSERT OR REPLACE INTO speech_policy (book_slug, rendition, config)
                 VALUES (?1, 'text', ?2)",
                &[book, config],
            )
            .await;
        }
        for book in ["asked", "tasks", "silent"] {
            sql(
                "INSERT INTO audio_tasks (book_slug, rendition, lang, rel_path, content_hash,
                                          leaf_kind, voice) VALUES (?1,'text','en','01.md','h','k','v')",
                &[book],
            )
            .await;
        }
        for (profile, content, status) in [
            ("ready", "h", "ready"),
            ("stale", "older", "ready"),
            ("waiting", "h", "queued"),
        ] {
            sql(
                "INSERT INTO speech_audio (book_slug, rendition, lang, rel_path, content_hash,
                                           profile, recipe, status, audio_hash, marks_hash)
                 VALUES ('tasks', 'text', 'en', '01.md', ?2, ?1, 'r', ?3, 'a', 'm')",
                &[profile, content, status],
            )
            .await;
        }

        let moved = store.reopen().await;
        let mut on = Vec::new();
        for book in ["asked", "all", "tasks", "never", "silent"] {
            if moved.audio_on(book).await.unwrap() {
                on.push(book);
            }
        }
        assert_eq!(on, ["all", "tasks"]);
        // The scripts are those that a publish writes, but for the narration that
        // the fixture does not have.
        let after = moved.chapter_states().await.unwrap();
        for (before, after) in before.iter().zip(&after) {
            let narrated = after.rel_path == "02.md";
            assert_eq!(before.speech_hash == after.speech_hash, !narrated);
        }
        let row = moved.get_chapter("tasks", "text", "en", "02.md").await;
        let texts = moved.speech_script(&row.unwrap().unwrap()).await.unwrap();
        assert_eq!(texts, ["Two rows"]);
        let voices = moved.speech_assets(None).await.unwrap();
        assert_eq!(voices.len(), 1);
        assert_eq!(voices[0].profile, "ready");
        // The audio that is there counts, and the rest is found again.
        assert_eq!(moved.queue_missing(Some("tasks")).await.unwrap(), 1);
        let config = moved.speech_config("asked", "text").await.unwrap();
        let kept: SpeechConfig = serde_json::from_str(r#"{"bitrate_kbps":128}"#).unwrap();
        assert_eq!(config, kept);
        let (before, now) = (state.unwrap(), moved.state().await.unwrap());
        assert_eq!(now.root_hash, before.root_hash);
        let learn = "devices learn of the switches";
        assert_eq!(now.content_epoch, before.content_epoch + 1, "{learn}");
        // It happens once.
        assert_eq!(
            store.reopen().await.chapter_states().await.unwrap().len(),
            after.len()
        );
        assert!(moved.db().check().await.unwrap().is_empty());
    }
}
