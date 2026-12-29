//! Bounded, restartable reconciliation of automatic audio preparation.
//!
//! The scan repeats forever, so an unchanged chapter must cost almost nothing:
//! a page never reads a chapter's body, and a chapter whose stored state already
//! matches its target is not written.
use super::db::statement;
use super::model::ChapterRecord;
use super::sqlite::{SqliteStore, now_millis};
use crate::speech::{Generation, Recipe, SpeechPolicy};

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

impl SqliteStore {
    pub async fn prepare_speech_page(
        &self,
        cursor: &mut (String, String, String, String),
    ) -> Result<bool, String> {
        let page =
            statement("preparation_page").chapter(&cursor.0, &cursor.1, &cursor.2, &cursor.3);
        let rows: Vec<ScanRow> = self.db.rows(page).await?;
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
                    let read = self.policy(&row.book_slug, &row.rendition).await?;
                    let read = settings.insert((
                        row.book_slug.clone(),
                        row.rendition.clone(),
                        read.policy,
                        read.voice,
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

    /// Bring one chapter's preparation row and queued work to its target. If the
    /// settings change meanwhile, nothing is written and the next pass decides.
    async fn reconcile_speech(&self, row: &ChapterRecord) -> Result<(), String> {
        let read = self.policy(&row.book_slug, &row.rendition).await?;
        let key = |name| {
            statement(name).chapter(&row.book_slug, &row.rendition, &row.lang, &row.rel_path)
        };
        let Some(target) = Target::of(&read.policy, read.voice.as_deref(), row) else {
            let batch = ["preparation_drop_variants", "preparation_drop"];
            let batch = batch.map(|name| key(name).bind(read.revision)).to_vec();
            return self.db.batch(batch).await.map(|_| ());
        };
        let mut batch = vec![
            key("preparation_put")
                .bind(&row.content_hash)
                .bind(target.recipe.id())
                .bind(target.ready)
                .bind(read.revision),
        ];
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
            batch.push(
                key("preparation_enqueue")
                    .bind(&row.content_hash)
                    .bind(kind)
                    .bind(voice)
                    .bind(now_millis())
                    .bind(read.revision),
            );
        }
        self.db.batch(batch).await?;
        if !target.ready && target.has_audio_options {
            self.queue_speech_priority(row, &target.recipe, 0).await?;
        }
        Ok(())
    }

    /// How much automatic narration there is, after pausing or resuming it.
    pub(super) async fn prepared(&self, paused: Option<bool>) -> Result<serde_json::Value, String> {
        if let Some(paused) = paused {
            self.db
                .execute(statement("speech_pause").bind(paused))
                .await?;
        }
        let paused: Option<(bool,)> = self.db.row(statement("speech_paused")).await?;
        let paused = paused.is_some_and(|(paused,)| paused);
        let counts: Option<(i64, i64, i64, i64)> =
            self.db.row(statement("preparation_counts")).await?;
        let (total, ready, running, failed) = counts.unwrap_or_default();
        Ok(
            serde_json::json!({"paused":paused,"total":total,"ready":ready,"running":running,"failed":failed,"waiting":(total-ready-running-failed).max(0)}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::testing::{Fixture, chapter as text_chapter};

    const HEART: &str = "kokoro:af_heart";

    fn chapter(slug: &str, rel_path: &str, source: &str, render_version: i32) -> ChapterRecord {
        ChapterRecord {
            render_version,
            ..text_chapter(slug, rel_path, source, "Hello")
        }
    }

    async fn pass(store: &Fixture) {
        let mut cursor = Default::default();
        while !store.prepare_speech_page(&mut cursor).await.unwrap() {}
    }

    /// `(content_hash, leaf_kind, voice, status)` of a chapter's default task.
    async fn task(
        store: &Fixture,
        slug: &str,
        rel_path: &str,
    ) -> Option<(String, String, String, String)> {
        sqlx::query_as("SELECT content_hash,leaf_kind,voice,status FROM audio_tasks WHERE book_slug=$1 AND rel_path=$2")
            .bind(slug).bind(rel_path).fetch_optional(store.db().pool()).await.unwrap()
    }

    /// `(content_hash, status)` of every variant job of a chapter.
    async fn variants(store: &Fixture, slug: &str, rel_path: &str) -> Vec<(String, String)> {
        sqlx::query_as("SELECT content_hash,status FROM speech_audio WHERE book_slug=$1 AND rel_path=$2 ORDER BY profile")
            .bind(slug).bind(rel_path).fetch_all(store.db().pool()).await.unwrap()
    }

    async fn prepared(
        store: &Fixture,
        slug: &str,
        rel_path: &str,
    ) -> Option<(String, String, bool)> {
        sqlx::query_as("SELECT content_hash,profile,ready FROM speech_preparation WHERE book_slug=$1 AND rel_path=$2")
            .bind(slug).bind(rel_path).fetch_optional(store.db().pool()).await.unwrap()
    }

    async fn set_status(store: &Fixture, slug: &str, rel_path: &str, status: &str) {
        for table in ["audio_tasks", "speech_audio"] {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "UPDATE {table} SET status=$3 WHERE book_slug=$1 AND rel_path=$2"
            )))
            .bind(slug)
            .bind(rel_path)
            .bind(status)
            .execute(store.db().pool())
            .await
            .unwrap();
        }
    }

    #[tokio::test]
    async fn an_unchanged_library_is_neither_written_nor_read_in_full() {
        let slug = "preparation-unchanged-test";
        let store = Fixture::new().await;
        store.book(slug).await;
        // Every state a chapter can rest in, plus enough chapters for two pages.
        let mut paths: Vec<String> = (0..40).map(|n| format!("plain-{n:02}.md")).collect();
        for state in ["queued", "running", "failed", "ready"] {
            paths.push(format!("default-{state}.md"));
            paths.push(format!("variant-{state}.md"));
        }
        paths.push("excluded.md".into());
        for path in &paths {
            store.chapter(&chapter(slug, path, "source", 1)).await;
        }
        let variant = format!(r#"{{"default_voice":"{HEART}"}}"#);
        store
            .configure(
                slug,
                &format!(
                    r#"{{"generation":"all","chapters":{{"excluded.md":{{"generation":"on_demand"}},
                "variant-queued.md":{variant},"variant-running.md":{variant},
                "variant-failed.md":{variant},"variant-ready.md":{variant}}}}}"#
                ),
            )
            .await;
        pass(&store).await;
        let voice = task(&store, slug, "default-ready.md").await.unwrap().2;
        for path in paths.iter().filter(|p| p.starts_with("plain")) {
            store.bake(slug, path, &voice).await;
            set_status(&store, slug, path, "done").await;
        }
        store.bake(slug, "default-ready.md", &voice).await;
        set_status(&store, slug, "default-ready.md", "done").await;
        for state in ["running", "failed"] {
            set_status(&store, slug, &format!("default-{state}.md"), state).await;
            set_status(&store, slug, &format!("variant-{state}.md"), state).await;
        }
        let recipe = crate::speech::Recipe::decode(HEART).unwrap().encode();
        store.bake(slug, "variant-ready.md", &recipe).await;
        set_status(&store, slug, "variant-ready.md", "ready").await;
        pass(&store).await;

        assert!(!variants(&store, slug, "variant-failed.md").await.is_empty());
        assert_eq!(prepared(&store, slug, "excluded.md").await, None);
        // SQLite counts every write, also one that stores the same values. And
        // without the bodies, a scan that read one would fail.
        let mut watch = store.db().watch().await.unwrap();
        let bodies: Vec<String> = store
            .chapter_states()
            .await
            .unwrap()
            .into_iter()
            .filter_map(|row| row.body_hash)
            .collect();
        for hash in &bodies {
            store.files().delete(hash).await.unwrap();
        }
        pass(&store).await;
        // A restarted server begins with an empty cursor and no memory.
        let restarted = store.reopen().await;
        let mut cursor = Default::default();
        while !restarted.prepare_speech_page(&mut cursor).await.unwrap() {}
        assert!(!watch.changed().await.unwrap());
    }

    #[tokio::test]
    async fn every_change_is_still_picked_up_and_finished_audio_is_kept() {
        let slug = "preparation-triggers-test";
        let store = Fixture::new().await;
        store.book(slug).await;
        for path in ["done.md", "edited.md", "failed.md", "lost.md"] {
            store.chapter(&chapter(slug, path, "source", 1)).await;
        }
        store.configure(slug, r#"{"generation":"all"}"#).await;
        pass(&store).await;
        let voice = task(&store, slug, "done.md").await.unwrap().2;
        for path in ["done.md", "edited.md"] {
            store.bake(slug, path, &voice).await;
            set_status(&store, slug, path, "done").await;
        }
        set_status(&store, slug, "failed.md", "failed").await;
        pass(&store).await;
        assert!(prepared(&store, slug, "done.md").await.unwrap().2);

        // A changed chapter.
        store
            .chapter(&chapter(slug, "edited.md", "edited", 1))
            .await;
        pass(&store).await;
        let edited = task(&store, slug, "edited.md").await.unwrap();
        assert_eq!((edited.0.as_str(), edited.3.as_str()), ("edited", "queued"));
        let row = prepared(&store, slug, "edited.md").await.unwrap();
        assert_eq!((row.0.as_str(), row.2), ("edited", false));

        // A renderer version change keeps finished audio, and names new work.
        for path in ["done.md", "lost.md"] {
            store.chapter(&chapter(slug, path, "source", 2)).await;
        }
        // The historical "done without audio" row must run again.
        set_status(&store, slug, "lost.md", "done").await;
        pass(&store).await;
        assert_eq!(task(&store, slug, "done.md").await.unwrap().3, "done");
        let lost = task(&store, slug, "lost.md").await.unwrap();
        assert_eq!(lost.3, "queued");
        assert!(lost.1.starts_with("text:2:tts:"));

        // Work that was lost after its preparation row was committed.
        sqlx::query("DELETE FROM audio_tasks WHERE book_slug=$1 AND rel_path='lost.md'")
            .bind(slug)
            .execute(store.db().pool())
            .await
            .unwrap();
        pass(&store).await;
        assert_eq!(task(&store, slug, "lost.md").await.unwrap().3, "queued");

        // A failure waits for a retry; the scan does not undo that retry.
        assert_eq!(task(&store, slug, "failed.md").await.unwrap().3, "failed");
        store.retry_failed_audio_tasks(Some(slug)).await.unwrap();
        pass(&store).await;
        assert_eq!(task(&store, slug, "failed.md").await.unwrap().3, "queued");
        set_status(&store, slug, "failed.md", "failed").await;
        store.chapter(&chapter(slug, "failed.md", "fixed", 1)).await;
        pass(&store).await;
        let fixed = task(&store, slug, "failed.md").await.unwrap();
        assert_eq!((fixed.0.as_str(), fixed.3.as_str()), ("fixed", "queued"));

        // A new synthesis revision changes the profile, not the finished bake.
        let current = prepared(&store, slug, "done.md").await.unwrap();
        sqlx::query("UPDATE speech_preparation SET profile='old-revision' WHERE book_slug=$1")
            .bind(slug)
            .execute(store.db().pool())
            .await
            .unwrap();
        pass(&store).await;
        assert_eq!(prepared(&store, slug, "done.md").await.unwrap(), current);
        assert_eq!(task(&store, slug, "done.md").await.unwrap().3, "done");

        // A changed rendition voice re-bakes in the legacy encoding.
        store.book_with_voice(slug, Some("en-US-GuyNeural")).await;
        pass(&store).await;
        let voiced = task(&store, slug, "done.md").await.unwrap();
        assert_eq!(
            (voiced.2.as_str(), voiced.3.as_str()),
            ("en-US-GuyNeural", "queued")
        );

        // A changed voice setting queues the new recipe exactly once.
        store
            .configure(
                slug,
                &format!(r#"{{"generation":"all","default_voice":"{HEART}"}}"#),
            )
            .await;
        pass(&store).await;
        pass(&store).await;
        let queued = vec![("source".to_string(), "queued".to_string())];
        assert_eq!(variants(&store, slug, "done.md").await, queued);
        // Losing the job after the preparation row was committed queues it again.
        sqlx::query("DELETE FROM speech_audio WHERE book_slug=$1 AND rel_path='done.md'")
            .bind(slug)
            .execute(store.db().pool())
            .await
            .unwrap();
        pass(&store).await;
        assert_eq!(variants(&store, slug, "done.md").await, queued);

        // Turning preparation off removes the row and its queued work, also
        // when only the queued work is left.
        store
            .configure(
                slug,
                &format!(r#"{{"generation":"on_demand","default_voice":"{HEART}"}}"#),
            )
            .await;
        sqlx::query("DELETE FROM speech_preparation WHERE book_slug=$1 AND rel_path='done.md'")
            .bind(slug)
            .execute(store.db().pool())
            .await
            .unwrap();
        pass(&store).await;
        for path in ["done.md", "edited.md"] {
            assert_eq!(prepared(&store, slug, path).await, None);
            assert!(variants(&store, slug, path).await.is_empty());
        }
    }
}
