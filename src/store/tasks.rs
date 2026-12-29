//! The queue of default narration, one task for each chapter that needs audio.

use super::db::{Statement, statement};
use super::model::{AudioBake, AudioTask};
use super::sqlite::{OBJECTS_GONE, SqliteStore, now_millis, objects_fence};
use crate::speech::Generation;

impl AudioTask {
    fn key(&self, name: &'static str) -> Statement {
        statement(name).chapter(&self.book_slug, &self.rendition, &self.lang, &self.rel_path)
    }
}

impl SqliteStore {
    /// Claim the next runnable task: highest priority, then oldest first. One
    /// statement selects and marks it, so two workers never get the same one.
    pub async fn claim_audio_task(&self, interactive: bool) -> Result<Option<AudioTask>, String> {
        let claim = statement("audio_task_claim")
            .bind(now_millis())
            .bind(interactive);
        let Some(task): Option<AudioTask> = self.db.returning(claim).await? else {
            return Ok(None);
        };
        if task.priority < 100 {
            let policy = self.policy(&task.book_slug, &task.rendition).await?;
            let options = policy.policy.effective(&task.lang, &task.rel_path).options;
            let unwanted = options.generation == Some(Generation::OnDemand)
                || (task.automatic
                    && (options.generation != Some(Generation::All)
                        || options.resolve(&task.lang, policy.voice.as_deref()) != task.voice));
            if unwanted {
                self.db
                    .execute(task.key("audio_task_drop").bind(task.attempts))
                    .await?;
                return Ok(None);
            }
        }
        Ok(Some(task))
    }

    /// Mark a claimed task done — only if it is still the task that was claimed
    /// (`running`, same source + transform). A sync that re-queued the row for
    /// new content while this run was in flight must not be overwritten to
    /// `done`. Returns whether the row was updated.
    pub async fn finish_audio_task(&self, task: &AudioTask) -> Result<bool, String> {
        let finish = task
            .key("audio_task_finish")
            .bind(&task.content_hash)
            .bind(&task.leaf_kind)
            .bind(now_millis());
        Ok(self.db.execute(finish).await? > 0)
    }

    /// Mark a claimed task failed (or re-queue for another attempt, capped) —
    /// with the same "still the claimed task" guard as `finish_audio_task`.
    pub async fn fail_audio_task(
        &self,
        task: &AudioTask,
        error: &str,
        max_attempts: i32,
    ) -> Result<(), String> {
        let fail = task
            .key("audio_task_fail")
            .bind(&task.content_hash)
            .bind(&task.leaf_kind)
            .bind(now_millis())
            .bind(error)
            .bind(max_attempts);
        self.db.execute(fail).await.map(|_| ())
    }

    /// Startup reaper: a `running` task left by a crashed/restarted server is
    /// re-queued so the worker picks it up again.
    pub async fn requeue_running_audio_tasks(&self) -> Result<u64, String> {
        self.db
            .execute(statement("audio_task_requeue_running"))
            .await
    }

    /// Give each failed task one more attempt once it has rested for `min_age_ms`.
    /// A synthesis provider outage (an Edge handshake change, a network partition)
    /// exhausts every attempt within seconds; without this, whole books stay
    /// failed until an operator retries them. Chapters with nothing speakable
    /// (`silent_error`) never recover by retrying, and tasks first enqueued more
    /// than `max_age_ms` ago are left to explicit retry.
    pub async fn revive_failed_audio_tasks(
        &self,
        min_age_ms: i64,
        max_age_ms: i64,
        max_attempts: i32,
        silent_error: &str,
    ) -> Result<u64, String> {
        let now = now_millis();
        let revive = statement("audio_task_revive")
            .bind(max_attempts)
            .bind(silent_error)
            .bind(now - min_age_ms)
            .bind(now - max_age_ms);
        self.db.execute(revive).await
    }

    /// Re-queue all `failed` tasks (the `liveview tasks retry` path); scope to one
    /// book when `book_slug` is `Some`.
    pub async fn retry_failed_audio_tasks(&self, book_slug: Option<&str>) -> Result<u64, String> {
        self.db
            .execute(statement("audio_task_retry").bind(book_slug))
            .await
    }

    /// Record synthesized audio on a chapter — only if the chapter still holds
    /// the content it was made from, does not already carry audio for this
    /// voice, and the policy still asks for the voice. `false` when nothing was
    /// written: the result is stale, or a concurrent synthesis was first and its
    /// pair should be served, so audio and marks stay consistent. An error when
    /// the objects are not registered any more: the work has to be done again.
    pub(super) async fn bake_audio(&self, bake: &AudioBake<'_>) -> Result<bool, String> {
        loop {
            let policy = self.policy(bake.book_slug, bake.rendition).await?;
            let options = policy.policy.effective(bake.lang, bake.rel_path).options;
            if (bake.voice.starts_with("speech-v1:") || options != Default::default())
                && options.resolve(bake.lang, policy.voice.as_deref()) != bake.voice
            {
                return Ok(false);
            }
            let key = |name| {
                statement(name)
                    .chapter(bake.book_slug, bake.rendition, bake.lang, bake.rel_path)
                    .bind(bake.content_hash)
                    .bind(bake.voice)
                    .bind(policy.revision)
            };
            let changes = self
                .db
                .batch(vec![
                    objects_fence(&[bake.audio_hash, bake.marks_hash]),
                    key("audio_bake_epoch"),
                    key("audio_bake")
                        .bind(bake.audio_hash)
                        .bind(bake.marks_hash),
                    statement("objects_fence_end"),
                ])
                .await?;
            if changes[0] == 0 {
                return Err(OBJECTS_GONE.into());
            }
            if changes[2] > 0 {
                return Ok(true);
            }
            if self.state().await?.policy_revision == policy.revision {
                return Ok(false);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::content::ContentStore;
    use super::super::testing::{Fixture, chapter};
    use super::*;

    const HOUR: i64 = 3_600_000;

    async fn queued(paths: &[&str]) -> Fixture {
        let store = Fixture::new().await;
        store.book("b").await;
        for path in paths {
            store.chapter(&chapter("b", path, "h", "words")).await;
            store.task("b", path, "h", "v").await;
        }
        store
    }

    async fn status(store: &Fixture, path: &str) -> String {
        let tasks = store.all_audio_tasks().await.unwrap();
        let task = tasks.into_iter().find(|task| task.rel_path == path);
        task.unwrap().status
    }

    #[tokio::test]
    async fn workers_that_claim_at_once_get_different_tasks() {
        let paths: Vec<String> = (0..12).map(|n| format!("{n:02}.md")).collect();
        let store = queued(&paths.iter().map(String::as_str).collect::<Vec<_>>()).await;
        let mut workers = Vec::new();
        for _ in 0..4 {
            let worker = store.reopen().await;
            workers.push(tokio::spawn(async move {
                let mut claimed = Vec::new();
                while let Some(task) = worker.claim_audio_task(false).await.unwrap() {
                    claimed.push(task.rel_path);
                }
                claimed
            }));
        }
        let mut claimed = Vec::new();
        for worker in workers {
            claimed.extend(worker.await.unwrap());
        }
        claimed.sort();
        assert_eq!(claimed, paths);
    }

    #[tokio::test]
    async fn an_identical_task_keeps_its_state_until_it_is_forced() {
        let store = queued(&["00.md"]).await;
        let task = store.claim_audio_task(false).await.unwrap().unwrap();
        assert!(store.finish_audio_task(&task).await.unwrap());
        store.task("b", "00.md", "h", "v").await;
        assert_eq!(status(&store, "00.md").await, "done");
        store
            .apply(super::super::publish::Changes {
                requeue_audio: vec![("b".into(), "text".into(), "en".into(), "00.md".into())],
                ..Default::default()
            })
            .await;
        assert_eq!(status(&store, "00.md").await, "queued");
    }

    #[tokio::test]
    async fn finishing_a_superseded_task_leaves_the_new_one_queued() {
        let store = queued(&["00.md"]).await;
        let claimed = store.claim_audio_task(false).await.unwrap().unwrap();
        // A sync queues the row for new content while the synthesis runs.
        store.task("b", "00.md", "h2", "v").await;
        assert!(!store.finish_audio_task(&claimed).await.unwrap());
        store.fail_audio_task(&claimed, "boom", 1).await.unwrap();
        assert_eq!(status(&store, "00.md").await, "queued");
    }

    #[tokio::test]
    async fn failed_tasks_get_one_more_attempt_after_resting() {
        let store = queued(&["00.md", "01.md", "02.md"]).await;
        let now = now_millis();
        // A rested provider failure, a silent chapter, and an abandoned task.
        for (path, error, enqueued) in [
            ("00.md", "edge 403", now - 3 * HOUR),
            ("01.md", "silent", now - 3 * HOUR),
            ("02.md", "edge 403", now - 9 * 24 * HOUR),
        ] {
            sqlx::query(
                "UPDATE audio_tasks SET status = 'failed', attempts = 4, error = ?2,
                     finished_at = ?3, enqueued_at = ?4 WHERE rel_path = ?1",
            )
            .bind(path)
            .bind(error)
            .bind(now - 2 * HOUR)
            .bind(enqueued)
            .execute(store.db().pool())
            .await
            .unwrap();
        }
        let revive = || store.revive_failed_audio_tasks(HOUR, 7 * 24 * HOUR, 4, "silent");
        assert_eq!(revive().await.unwrap(), 1);
        assert_eq!(status(&store, "00.md").await, "queued");
        assert_eq!(status(&store, "01.md").await, "failed");
        assert_eq!(status(&store, "02.md").await, "failed");
        // One attempt is left, and a fresh failure has to rest again.
        let task = store.claim_audio_task(false).await.unwrap().unwrap();
        assert_eq!(task.attempts, 4);
        store.fail_audio_task(&task, "edge 403", 4).await.unwrap();
        assert_eq!(status(&store, "00.md").await, "failed");
        assert_eq!(revive().await.unwrap(), 0);
        assert_eq!(store.retry_failed_audio_tasks(Some("b")).await.unwrap(), 3);
    }

    #[tokio::test]
    async fn audio_is_recorded_only_for_the_text_and_voice_it_was_made_from() {
        let store = queued(&["00.md"]).await;
        store.registered(&["a0", "a1", "a2", "a3", "a4"]).await;
        let bake = async |content: &str, voice: &str, audio: &str| {
            store
                .set_chapter_audio(&AudioBake {
                    book_slug: "b",
                    rendition: "text",
                    lang: "en",
                    rel_path: "00.md",
                    content_hash: content,
                    voice,
                    audio_hash: audio,
                    marks_hash: audio,
                })
                .await
        };
        let audio = async || {
            let row = store.get_chapter("b", "text", "en", "00.md").await;
            let row = row.unwrap().unwrap();
            (row.audio_hash, row.audio_voice)
        };
        let root = async || store.manifest_root().await.unwrap();
        let before = root().await;
        assert!(!bake("old", "v1", "a0").await.unwrap());
        assert_eq!(
            (audio().await, root().await),
            ((None, None), before.clone())
        );
        assert!(bake("h", "v1", "a1").await.unwrap());
        let baked = root().await;
        assert_ne!(baked, before, "the manifest lists the audio");
        // The first pair for a voice stays; another voice replaces it.
        assert!(!bake("h", "v1", "a2").await.unwrap());
        assert_eq!(root().await, baked);
        assert_eq!(audio().await, (Some("a1".into()), Some("v1".into())));
        assert!(bake("h", "v2", "a3").await.unwrap());
        let kept = (Some("a3".into()), Some("v2".into()));
        assert_eq!(audio().await, kept);
        // Collected before it was recorded: an error, so the task runs again.
        store.condemn_assets().await;
        let baked = root().await;
        assert!(bake("h", "v3", "a4").await.is_err());
        assert!(store.replace_audio_hash("a3", "a4").await.is_err());
        assert_eq!((audio().await, root().await), (kept, baked));
    }
}
