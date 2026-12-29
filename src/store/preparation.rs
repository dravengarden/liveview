//! Bounded, restartable reconciliation of automatic audio preparation.
//!
//! The scan repeats forever, so an unchanged chapter must cost almost nothing:
//! a page never selects a chapter body, and a chapter whose stored state already
//! matches its target opens no transaction and writes no row.
use super::{
    model::ChapterRecord,
    pg::PgStore,
    speech::{read_legacy_voice, read_policy},
};
use crate::speech::{Generation, Recipe, SpeechPolicy};

/// One page of chapters with the preparation state stored for them. The bodies
/// are NULL constants, so PostgreSQL does not fetch their TOAST values. Queue
/// state is only returned where `ScanRow::is_settled` needs it.
const SCAN_PAGE: &str = "
SELECT c.*,
       p.content_hash = c.content_hash AS prepared_current,
       p.profile AS prepared_profile,
       p.ready AS prepared_ready,
       t.voice AS task_voice,
       t.status AS task_status,
       (NOT p.ready AND EXISTS (
           SELECT 1 FROM speech_audio s
           WHERE s.book_slug = c.book_slug AND s.rendition = c.rendition
             AND s.lang = c.lang AND s.rel_path = c.rel_path
             AND s.profile = p.profile AND s.content_hash = c.content_hash
       )) IS TRUE AS has_variant,
       (p.book_slug IS NULL AND EXISTS (
           SELECT 1 FROM speech_audio s
           WHERE s.book_slug = c.book_slug AND s.rendition = c.rendition
             AND s.lang = c.lang AND s.rel_path = c.rel_path
             AND s.priority < 100 AND s.status = 'queued'
       )) AS has_automatic_variant
FROM (
    SELECT book_slug, rendition, lang, rel_path, file_type,
           NULL::text AS html, NULL::text AS markdown,
           asset_hash, audio_hash, marks_hash, content_hash, render_version, audio_voice
    FROM chapters
    WHERE file_type = 'markdown' AND (book_slug, rendition, lang, rel_path) > ($1, $2, $3, $4)
    ORDER BY book_slug, rendition, lang, rel_path
    LIMIT 32
) c
LEFT JOIN speech_preparation p USING (book_slug, rendition, lang, rel_path)
LEFT JOIN audio_tasks t
    ON t.book_slug = c.book_slug AND t.rendition = c.rendition
   AND t.lang = c.lang AND t.rel_path = c.rel_path
   AND t.content_hash = c.content_hash AND NOT p.ready
ORDER BY c.book_slug, c.rendition, c.lang, c.rel_path";

#[derive(sqlx::FromRow)]
struct ScanRow {
    /// `html` and `markdown` are always `None` here.
    #[sqlx(flatten)]
    chapter: ChapterRecord,
    /// `None` without a preparation row, `Some(false)` when it is for old source.
    prepared_current: Option<bool>,
    prepared_profile: Option<String>,
    prepared_ready: Option<bool>,
    /// The default-audio task for the current source, unless already ready.
    task_voice: Option<String>,
    task_status: Option<String>,
    /// The prepared recipe already has a variant job for the current source.
    has_variant: bool,
    /// Automatic work is still queued although nothing is prepared.
    has_automatic_variant: bool,
}

/// The audio that the effective policy asks for on one chapter.
struct Target {
    recipe: Recipe,
    /// `audio_voice` of a finished bake: a bare voice or an encoded recipe.
    voice: String,
    has_audio_options: bool,
    ready: bool,
}

impl Target {
    /// `None` when the chapter is not prepared automatically.
    fn of(policy: &SpeechPolicy, legacy: Option<&str>, row: &ChapterRecord) -> Option<Self> {
        let options = policy.effective(&row.lang, &row.rel_path).options;
        if options.generation != Some(Generation::All) {
            return None;
        }
        let voice = options.resolve(&row.lang, legacy);
        let has_audio_options = options.has_audio_options();
        let ready = row.audio_hash.is_some()
            && row.marks_hash.is_some()
            && (row.audio_voice.as_deref() == Some(&voice)
                || (row.audio_voice.is_none() && !has_audio_options));
        Some(Self {
            recipe: options.recipe(&options.default_for(&row.lang, legacy)),
            voice,
            has_audio_options,
            ready,
        })
    }
}

impl ScanRow {
    /// Whether reconciling this chapter would change nothing. This mirrors the
    /// write conditions of `reconcile_speech`; a stale answer only delays the
    /// work to the next pass, because it is never stored.
    fn is_settled(&self, target: Option<&Target>) -> bool {
        let Some(target) = target else {
            return self.prepared_current.is_none() && !self.has_automatic_variant;
        };
        if self.prepared_current != Some(true)
            || self.prepared_ready != Some(target.ready)
            || self.prepared_profile.as_deref() != Some(&target.recipe.id())
        {
            return false;
        }
        let has_task = self.task_voice.as_deref() == Some(&target.voice);
        target.ready
            || if target.has_audio_options {
                has_task || self.has_variant
            } else {
                // A done task without its audio is historical and runs again.
                has_task && self.task_status.as_deref() != Some("done")
            }
    }
}

impl PgStore {
    pub async fn prepare_speech_page(
        &self,
        cursor: &mut (String, String, String, String),
    ) -> Result<bool, String> {
        let rows: Vec<ScanRow> = sqlx::query_as(SCAN_PAGE)
            .bind(&cursor.0)
            .bind(&cursor.1)
            .bind(&cursor.2)
            .bind(&cursor.3)
            .fetch_all(&self.pool)
            .await
            .map_err(|e| e.to_string())?;
        if rows.is_empty() {
            *cursor = Default::default();
            return Ok(true);
        }
        // Rows are ordered, so one entry reads each rendition once per page.
        let mut settings: Option<(String, String, SpeechPolicy, Option<String>)> = None;
        for scanned in rows {
            let row = &scanned.chapter;
            *cursor = (
                row.book_slug.clone(),
                row.rendition.clone(),
                row.lang.clone(),
                row.rel_path.clone(),
            );
            let (policy, legacy) = match &settings {
                Some((book, rendition, policy, legacy))
                    if *book == row.book_slug && *rendition == row.rendition =>
                {
                    (policy, legacy)
                }
                _ => {
                    let mut connection = self.pool.acquire().await.map_err(|e| e.to_string())?;
                    let policy =
                        read_policy(&mut connection, &row.book_slug, &row.rendition).await?;
                    let legacy =
                        read_legacy_voice(&mut connection, &row.book_slug, &row.rendition).await?;
                    let read = settings.insert((
                        row.book_slug.clone(),
                        row.rendition.clone(),
                        policy,
                        legacy,
                    ));
                    (&read.2, &read.3)
                }
            };
            if !scanned.is_settled(Target::of(policy, legacy.as_deref(), row).as_ref()) {
                self.reconcile_speech(row).await?;
            }
        }
        Ok(false)
    }

    /// Bring one chapter's preparation row and queued work to its target.
    async fn reconcile_speech(&self, row: &ChapterRecord) -> Result<(), String> {
        let mut tx = self.pool.begin().await.map_err(|e| e.to_string())?;
        sqlx::query("SELECT id FROM speech_defaults WHERE id=true FOR SHARE")
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        let policy = read_policy(&mut tx, &row.book_slug, &row.rendition).await?;
        let legacy = read_legacy_voice(&mut tx, &row.book_slug, &row.rendition).await?;
        let Some(target) = Target::of(&policy, legacy.as_deref(), row) else {
            sqlx::query("DELETE FROM speech_preparation WHERE book_slug=$1 AND rendition=$2 AND lang=$3 AND rel_path=$4").bind(&row.book_slug).bind(&row.rendition).bind(&row.lang).bind(&row.rel_path).execute(&mut *tx).await.map_err(|e|e.to_string())?;
            sqlx::query("DELETE FROM speech_audio WHERE book_slug=$1 AND rendition=$2 AND lang=$3 AND rel_path=$4 AND priority<100 AND status='queued'").bind(&row.book_slug).bind(&row.rendition).bind(&row.lang).bind(&row.rel_path).execute(&mut *tx).await.map_err(|e|e.to_string())?;
            return tx.commit().await.map_err(|e| e.to_string());
        };
        sqlx::query("INSERT INTO speech_preparation(book_slug,rendition,lang,rel_path,content_hash,profile,ready) SELECT book_slug,rendition,lang,rel_path,content_hash,$6,$7 FROM chapters WHERE book_slug=$1 AND rendition=$2 AND lang=$3 AND rel_path=$4 AND content_hash=$5 ON CONFLICT(book_slug,rendition,lang,rel_path) DO UPDATE SET content_hash=EXCLUDED.content_hash,profile=EXCLUDED.profile,ready=EXCLUDED.ready WHERE (speech_preparation.content_hash,speech_preparation.profile,speech_preparation.ready) IS DISTINCT FROM (EXCLUDED.content_hash,EXCLUDED.profile,EXCLUDED.ready)")
                .bind(&row.book_slug).bind(&row.rendition).bind(&row.lang).bind(&row.rel_path).bind(&row.content_hash).bind(target.recipe.id()).bind(target.ready).execute(&mut *tx).await.map_err(|e|e.to_string())?;
        if !target.ready && !target.has_audio_options {
            let voice = &target.voice;
            let kind = if crate::config::RenditionKind::Audio.is(&row.rendition) {
                format!(
                    "audio:{}:{voice}:{}",
                    row.render_version,
                    crate::AUDIO_ENCODING_VERSION
                )
            } else {
                format!(
                    "text:{}:tts:{voice}:{}",
                    row.render_version,
                    crate::AUDIO_ENCODING_VERSION
                )
            };
            // Preserve terminal failures and in-flight sync jobs. Only a
            // changed source/recipe starts new work, using legacy encoding.
            sqlx::query("INSERT INTO audio_tasks(book_slug,rendition,lang,rel_path,content_hash,leaf_kind,voice,enqueued_at,automatic) SELECT book_slug,rendition,lang,rel_path,content_hash,$6,$7,$8,true FROM chapters WHERE book_slug=$1 AND rendition=$2 AND lang=$3 AND rel_path=$4 AND content_hash=$5 AND (audio_hash IS NULL OR marks_hash IS NULL OR audio_voice IS DISTINCT FROM $7) ON CONFLICT(book_slug,rendition,lang,rel_path) DO UPDATE SET content_hash=EXCLUDED.content_hash,leaf_kind=EXCLUDED.leaf_kind,voice=EXCLUDED.voice,status='queued',attempts=0,error=NULL,automatic=true,priority=0 WHERE audio_tasks.content_hash<>EXCLUDED.content_hash OR audio_tasks.voice<>EXCLUDED.voice OR audio_tasks.status='done'")
                    .bind(&row.book_slug).bind(&row.rendition).bind(&row.lang).bind(&row.rel_path).bind(&row.content_hash).bind(kind).bind(voice).bind(super::pg::now_millis()).execute(&mut *tx).await.map_err(|e|e.to_string())?;
        }
        tx.commit().await.map_err(|e| e.to_string())?;
        if !target.ready && target.has_audio_options {
            self.queue_speech_priority(row, &target.recipe, 0).await?;
        }
        Ok(())
    }

    pub async fn preparation_status(
        &self,
        paused: Option<bool>,
    ) -> Result<serde_json::Value, String> {
        if let Some(paused) = paused {
            sqlx::query("UPDATE speech_preparation_control SET paused=$1 WHERE id=true")
                .bind(paused)
                .execute(&self.pool)
                .await
                .map_err(|e| e.to_string())?;
        }
        let paused: bool =
            sqlx::query_scalar("SELECT paused FROM speech_preparation_control WHERE id=true")
                .fetch_one(&self.pool)
                .await
                .map_err(|e| e.to_string())?;
        let (total,ready,running,failed):(i64,i64,i64,i64)=sqlx::query_as("SELECT count(*),count(*) FILTER(WHERE p.ready OR s.status='ready'),count(*) FILTER(WHERE NOT p.ready AND (s.status='running' OR (s.status IS NULL AND t.status='running'))),count(*) FILTER(WHERE NOT p.ready AND (s.status='failed' OR (s.status IS NULL AND t.status='failed'))) FROM speech_preparation p JOIN chapters c USING(book_slug,rendition,lang,rel_path) LEFT JOIN speech_audio s ON s.book_slug=p.book_slug AND s.rendition=p.rendition AND s.lang=p.lang AND s.rel_path=p.rel_path AND s.profile=p.profile AND s.content_hash=p.content_hash LEFT JOIN audio_tasks t ON t.book_slug=p.book_slug AND t.rendition=p.rendition AND t.lang=p.lang AND t.rel_path=p.rel_path AND t.content_hash=p.content_hash WHERE p.content_hash=c.content_hash")
            .fetch_one(&self.pool).await.map_err(|e|e.to_string())?;
        Ok(
            serde_json::json!({"paused":paused,"total":total,"ready":ready,"running":running,"failed":failed,"waiting":(total-ready-running-failed).max(0)}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech::SpeechConfig;
    use crate::store::model::BookUpsert;

    const HEART: &str = "kokoro:af_heart";

    async fn open(slug: &str) -> Option<PgStore> {
        let url = crate::store::test_database_url("store::preparation")?;
        let pg = PgStore::open(&url).await.unwrap();
        pg.migrate().await.unwrap();
        pg.delete_book(slug).await.unwrap();
        pg.upsert_book(&BookUpsert {
            slug,
            label: "Preparation",
            description: None,
            tags: &[],
            collection: None,
            author: None,
            cover_hash: None,
            backdrop_hash: None,
            card_backdrop_hash: None,
            default_rendition: "text",
        })
        .await
        .unwrap();
        pg.upsert_rendition(slug, "text", "Read", "en", None, true, 0)
            .await
            .unwrap();
        pg.upsert_edition(slug, "text", "en", "English", 0)
            .await
            .unwrap();
        Some(pg)
    }

    fn chapter(slug: &str, rel_path: &str, source: &str, render_version: i32) -> ChapterRecord {
        ChapterRecord {
            book_slug: slug.into(),
            rendition: "text".into(),
            lang: "en".into(),
            rel_path: rel_path.into(),
            file_type: "markdown".into(),
            html: Some("<p>Hello</p>".into()),
            markdown: Some("Hello".into()),
            asset_hash: None,
            audio_hash: None,
            marks_hash: None,
            content_hash: source.into(),
            render_version,
            audio_voice: None,
        }
    }

    async fn configure(pg: &PgStore, slug: &str, config: &str) {
        let config: SpeechConfig = serde_json::from_str(config).unwrap();
        pg.set_speech_config(slug, "text", &config).await.unwrap();
    }

    async fn pass(pg: &PgStore) {
        let mut cursor = Default::default();
        while !pg.prepare_speech_page(&mut cursor).await.unwrap() {}
    }

    /// Every row version the scan can write. PostgreSQL moves a row to a new
    /// `ctid` on any update, even one that stores the same values.
    async fn versions(pg: &PgStore, slug: &str) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT format('preparation %s %s %s',rel_path,ctid,xmin) FROM speech_preparation WHERE book_slug=$1
             UNION ALL SELECT format('task %s %s %s',rel_path,ctid,xmin) FROM audio_tasks WHERE book_slug=$1
             UNION ALL SELECT format('variant %s %s %s',rel_path,ctid,xmin) FROM speech_audio WHERE book_slug=$1
             ORDER BY 1",
        )
        .bind(slug)
        .fetch_all(&pg.pool)
        .await
        .unwrap()
    }

    /// `(content_hash, leaf_kind, voice, status)` of a chapter's default task.
    async fn task(
        pg: &PgStore,
        slug: &str,
        rel_path: &str,
    ) -> Option<(String, String, String, String)> {
        sqlx::query_as("SELECT content_hash,leaf_kind,voice,status FROM audio_tasks WHERE book_slug=$1 AND rel_path=$2")
            .bind(slug).bind(rel_path).fetch_optional(&pg.pool).await.unwrap()
    }

    /// `(content_hash, status)` of every variant job of a chapter.
    async fn variants(pg: &PgStore, slug: &str, rel_path: &str) -> Vec<(String, String)> {
        sqlx::query_as("SELECT content_hash,status FROM speech_audio WHERE book_slug=$1 AND rel_path=$2 ORDER BY profile")
            .bind(slug).bind(rel_path).fetch_all(&pg.pool).await.unwrap()
    }

    async fn prepared(pg: &PgStore, slug: &str, rel_path: &str) -> Option<(String, String, bool)> {
        sqlx::query_as("SELECT content_hash,profile,ready FROM speech_preparation WHERE book_slug=$1 AND rel_path=$2")
            .bind(slug).bind(rel_path).fetch_optional(&pg.pool).await.unwrap()
    }

    async fn bake(pg: &PgStore, slug: &str, rel_path: &str, voice: &str) {
        sqlx::query("UPDATE chapters SET audio_hash='prep-audio',marks_hash='prep-marks',audio_voice=$3 WHERE book_slug=$1 AND rel_path=$2")
            .bind(slug).bind(rel_path).bind(voice).execute(&pg.pool).await.unwrap();
    }

    async fn set_status(pg: &PgStore, slug: &str, rel_path: &str, status: &str) {
        for table in ["audio_tasks", "speech_audio"] {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "UPDATE {table} SET status=$3 WHERE book_slug=$1 AND rel_path=$2"
            )))
            .bind(slug)
            .bind(rel_path)
            .bind(status)
            .execute(&pg.pool)
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn an_unchanged_library_is_neither_written_nor_read_in_full() {
        let slug = "preparation-unchanged-test";
        let Some(pg) = open(slug).await else { return };
        // Every state a chapter can rest in, plus enough chapters for two pages.
        let mut paths: Vec<String> = (0..40).map(|n| format!("plain-{n:02}.md")).collect();
        for state in ["queued", "running", "failed", "ready"] {
            paths.push(format!("default-{state}.md"));
            paths.push(format!("variant-{state}.md"));
        }
        paths.push("excluded.md".into());
        for path in &paths {
            pg.upsert_chapter(&chapter(slug, path, "source", 1))
                .await
                .unwrap();
        }
        let variant = format!(r#"{{"default_voice":"{HEART}"}}"#);
        configure(
            &pg,
            slug,
            &format!(
                r#"{{"generation":"all","chapters":{{"excluded.md":{{"generation":"on_demand"}},
                "variant-queued.md":{variant},"variant-running.md":{variant},
                "variant-failed.md":{variant},"variant-ready.md":{variant}}}}}"#
            ),
        )
        .await;
        pass(&pg).await;
        let voice = task(&pg, slug, "default-ready.md").await.unwrap().2;
        for path in paths.iter().filter(|p| p.starts_with("plain")) {
            bake(&pg, slug, path, &voice).await;
            set_status(&pg, slug, path, "done").await;
        }
        bake(&pg, slug, "default-ready.md", &voice).await;
        set_status(&pg, slug, "default-ready.md", "done").await;
        for state in ["running", "failed"] {
            set_status(&pg, slug, &format!("default-{state}.md"), state).await;
            set_status(&pg, slug, &format!("variant-{state}.md"), state).await;
        }
        let recipe = crate::speech::Recipe::decode(HEART).unwrap().encode();
        bake(&pg, slug, "variant-ready.md", &recipe).await;
        set_status(&pg, slug, "variant-ready.md", "ready").await;
        pass(&pg).await;

        let before = versions(&pg, slug).await;
        assert!(before.iter().any(|v| v.starts_with("variant ")));
        assert_eq!(prepared(&pg, slug, "excluded.md").await, None);
        pass(&pg).await;
        assert_eq!(versions(&pg, slug).await, before);

        // A restarted server begins with an empty cursor and no memory.
        let url = crate::store::test_database_url("store::preparation").unwrap();
        pass(&PgStore::open(&url).await.unwrap()).await;
        assert_eq!(versions(&pg, slug).await, before);

        let page: Vec<ScanRow> = sqlx::query_as(SCAN_PAGE)
            .bind(slug)
            .bind("")
            .bind("")
            .bind("")
            .fetch_all(&pg.pool)
            .await
            .unwrap();
        assert_eq!(page.len(), 32);
        assert!(
            page.iter()
                .all(|row| row.chapter.html.is_none() && row.chapter.markdown.is_none())
        );
        pg.delete_book(slug).await.unwrap();
    }

    #[tokio::test]
    async fn every_change_is_still_picked_up_and_finished_audio_is_kept() {
        let slug = "preparation-triggers-test";
        let Some(pg) = open(slug).await else { return };
        for path in ["done.md", "edited.md", "failed.md", "lost.md"] {
            pg.upsert_chapter(&chapter(slug, path, "source", 1))
                .await
                .unwrap();
        }
        configure(&pg, slug, r#"{"generation":"all"}"#).await;
        pass(&pg).await;
        let voice = task(&pg, slug, "done.md").await.unwrap().2;
        for path in ["done.md", "edited.md"] {
            bake(&pg, slug, path, &voice).await;
            set_status(&pg, slug, path, "done").await;
        }
        set_status(&pg, slug, "failed.md", "failed").await;
        pass(&pg).await;
        assert!(prepared(&pg, slug, "done.md").await.unwrap().2);

        // A changed chapter.
        pg.upsert_chapter(&chapter(slug, "edited.md", "edited", 1))
            .await
            .unwrap();
        pass(&pg).await;
        let edited = task(&pg, slug, "edited.md").await.unwrap();
        assert_eq!((edited.0.as_str(), edited.3.as_str()), ("edited", "queued"));
        let row = prepared(&pg, slug, "edited.md").await.unwrap();
        assert_eq!((row.0.as_str(), row.2), ("edited", false));

        // A renderer version change keeps finished audio, and names new work.
        for path in ["done.md", "lost.md"] {
            pg.upsert_chapter(&chapter(slug, path, "source", 2))
                .await
                .unwrap();
        }
        // The historical "done without audio" row must run again.
        set_status(&pg, slug, "lost.md", "done").await;
        pass(&pg).await;
        assert_eq!(task(&pg, slug, "done.md").await.unwrap().3, "done");
        let lost = task(&pg, slug, "lost.md").await.unwrap();
        assert_eq!(lost.3, "queued");
        assert!(lost.1.starts_with("text:2:tts:"));

        // Work that was lost after its preparation row was committed.
        sqlx::query("DELETE FROM audio_tasks WHERE book_slug=$1 AND rel_path='lost.md'")
            .bind(slug)
            .execute(&pg.pool)
            .await
            .unwrap();
        pass(&pg).await;
        assert_eq!(task(&pg, slug, "lost.md").await.unwrap().3, "queued");

        // A failure waits for a retry; the scan does not undo that retry.
        assert_eq!(task(&pg, slug, "failed.md").await.unwrap().3, "failed");
        pg.retry_failed_audio_tasks(Some(slug)).await.unwrap();
        pass(&pg).await;
        assert_eq!(task(&pg, slug, "failed.md").await.unwrap().3, "queued");
        set_status(&pg, slug, "failed.md", "failed").await;
        pg.upsert_chapter(&chapter(slug, "failed.md", "fixed", 1))
            .await
            .unwrap();
        pass(&pg).await;
        let fixed = task(&pg, slug, "failed.md").await.unwrap();
        assert_eq!((fixed.0.as_str(), fixed.3.as_str()), ("fixed", "queued"));

        // A new synthesis revision changes the profile, not the finished bake.
        let current = prepared(&pg, slug, "done.md").await.unwrap();
        sqlx::query("UPDATE speech_preparation SET profile='old-revision' WHERE book_slug=$1")
            .bind(slug)
            .execute(&pg.pool)
            .await
            .unwrap();
        pass(&pg).await;
        assert_eq!(prepared(&pg, slug, "done.md").await.unwrap(), current);
        assert_eq!(task(&pg, slug, "done.md").await.unwrap().3, "done");

        // A changed rendition voice re-bakes in the legacy encoding.
        pg.upsert_rendition(slug, "text", "Read", "en", Some("en-US-GuyNeural"), true, 0)
            .await
            .unwrap();
        pass(&pg).await;
        let voiced = task(&pg, slug, "done.md").await.unwrap();
        assert_eq!(
            (voiced.2.as_str(), voiced.3.as_str()),
            ("en-US-GuyNeural", "queued")
        );

        // A changed voice setting queues the new recipe exactly once.
        configure(
            &pg,
            slug,
            &format!(r#"{{"generation":"all","default_voice":"{HEART}"}}"#),
        )
        .await;
        pass(&pg).await;
        pass(&pg).await;
        let queued = vec![("source".to_string(), "queued".to_string())];
        assert_eq!(variants(&pg, slug, "done.md").await, queued);
        // Losing the job after the preparation row was committed queues it again.
        sqlx::query("DELETE FROM speech_audio WHERE book_slug=$1 AND rel_path='done.md'")
            .bind(slug)
            .execute(&pg.pool)
            .await
            .unwrap();
        pass(&pg).await;
        assert_eq!(variants(&pg, slug, "done.md").await, queued);

        // Turning preparation off removes the row and its queued work, also
        // when only the queued work is left.
        configure(
            &pg,
            slug,
            &format!(r#"{{"generation":"on_demand","default_voice":"{HEART}"}}"#),
        )
        .await;
        sqlx::query("DELETE FROM speech_preparation WHERE book_slug=$1 AND rel_path='done.md'")
            .bind(slug)
            .execute(&pg.pool)
            .await
            .unwrap();
        pass(&pg).await;
        for path in ["done.md", "edited.md"] {
            assert_eq!(prepared(&pg, slug, path).await, None);
            assert!(variants(&pg, slug, path).await.is_empty());
        }
        pg.delete_book(slug).await.unwrap();
    }
}
