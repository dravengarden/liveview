//! The queue of audio to be made, and the audio switch of a book.
//!
//! A job names the script it says ([`super::scripts`]), so an edit that changes
//! nothing spoken leaves it alone and any other ends it. One queue has the
//! default voice of a chapter (profile `''`) and the other voices a reader asked
//! for. A claim has a random token and a lease that is renewed: after a crash
//! another worker takes the job, and the first one can no longer record
//! anything.
//!
//! Nothing here runs for a book whose audio is off.

use std::collections::HashMap;

use serde_json::json;
use sqlx::FromRow;

use super::db::{Statement, lists, statement};
use super::model::{AudioBake, ChapterRecord};
use super::speech::{Policies, server_voice};
use super::sqlite::{OBJECTS_GONE, SqliteStore, now_millis, objects_fence, random_token};
use crate::speech::Recipe;

/// The work a reader waits for. One worker slot takes nothing else.
pub const ASKED: i64 = 100;
/// The chapters after the one that a reader asked for.
const NEXT: i64 = 60;
/// The other chapters of a book that a reader is listening to.
const SAME_BOOK: i64 = 50;
/// The chapters before the one that a reader asked for.
const EARLIER: i64 = 40;

/// A provider that is down fails every attempt within seconds, so failed work of
/// this kind also gets another attempt later; see [`SqliteStore::revive_jobs`].
const ATTEMPTS: i64 = 4;
/// Somebody waits for the answer, and can ask again.
const ASKED_ATTEMPTS: i64 = 1;

/// The default voice of a chapter.
const DEFAULT: &str = "";

/// A claimed job.
#[derive(Clone, Debug, FromRow)]
pub struct SpeechJob {
    pub book_slug: String,
    pub rendition: String,
    pub lang: String,
    pub rel_path: String,
    profile: String,
    /// The voice and its encoding, as [`Recipe::decode`] reads it.
    pub recipe: String,
    pub speech_hash: String,
    automatic: bool,
    attempts: i64,
    lease_token: String,
}

/// A chapter that audio is wanted for.
#[derive(Clone, Debug, FromRow)]
struct Wanted {
    book_slug: String,
    rendition: String,
    lang: String,
    rel_path: String,
    speech_hash: String,
}

/// The voices that renditions name, by (book, rendition).
pub type Voices = HashMap<(String, String), Option<String>>;

/// (rendition, language, path)
pub type ChapterOf<'a> = (&'a str, &'a str, &'a str);

impl SpeechJob {
    /// The statement `name` for this claim.
    fn claim(&self, name: &'static str) -> Statement {
        statement(name)
            .chapter(&self.book_slug, &self.rendition, &self.lang, &self.rel_path)
            .bind(&self.profile)
            .bind(&self.lease_token)
    }

    fn is_default(&self) -> bool {
        self.profile == DEFAULT
    }
}

/// The rows of [`enqueue_rows`] for the default voices of these chapters.
fn rows_of(
    wanted: &[(Wanted, i64)],
    policies: &Policies,
    voices: &Voices,
) -> Vec<serde_json::Value> {
    let rows = wanted.iter().map(|(chapter, priority)| {
        let voice = default_voice(voices, &chapter.book_slug, &chapter.rendition);
        let recipe = policies.of(&chapter.book_slug, &chapter.rendition).resolve(
            &chapter.lang,
            &chapter.rel_path,
            voice.as_deref(),
        );
        json!([
            chapter.book_slug,
            chapter.rendition,
            chapter.lang,
            chapter.rel_path,
            DEFAULT,
            recipe,
            chapter.speech_hash,
            priority,
            1
        ])
    });
    rows.collect()
}

/// Queue these rows under the settings of `revision`; within a publish only if
/// that is applied.
pub(super) fn enqueue_rows(
    rows: impl IntoIterator<Item = serde_json::Value>,
    revision: i64,
    publishing: bool,
) -> Vec<Statement> {
    lists(rows)
        .into_iter()
        .map(|list| {
            statement("job_enqueue")
                .bind(list)
                .bind(now_millis())
                .bind(revision)
                .bind(publishing)
        })
        .collect()
}

fn default_voice(voices: &Voices, book: &str, rendition: &str) -> Option<String> {
    voices
        .get(&(book.to_owned(), rendition.to_owned()))
        .cloned()
        .flatten()
        .or_else(server_voice)
}

impl SqliteStore {
    // ── What needs audio ─────────────────────────────────────────────────────

    pub async fn voices(&self) -> Result<Voices, String> {
        let rows: Vec<(String, String, Option<String>)> =
            self.db.rows(statement("rendition_voices")).await?;
        Ok(rows
            .into_iter()
            .map(|(book, rendition, voice)| ((book, rendition), voice))
            .collect())
    }

    /// Queue every chapter of `book`, or of all books, that has no audio for what
    /// it says now. Returns how many were queued. It only adds what is absent, so
    /// it repairs whatever an interrupted publish or switch left undone.
    pub async fn queue_missing(&self, book: Option<&str>) -> Result<u64, String> {
        self.queue_from(book, None).await
    }

    /// As [`Self::queue_missing`], with the chapter `first` at the head and the
    /// chapters after it next.
    async fn queue_from(
        &self,
        book: Option<&str>,
        first: Option<ChapterOf<'_>>,
    ) -> Result<u64, String> {
        loop {
            let revision = self.state().await?.policy_revision;
            let missing: Vec<Wanted> = self.db.rows(statement("audio_missing").bind(book)).await?;
            if missing.is_empty() {
                return Ok(0);
            }
            let priority = |chapter: &Wanted| match first {
                None => 0,
                Some((rendition, lang, path)) => {
                    let same = chapter.rendition == rendition && chapter.lang == lang;
                    match chapter.rel_path.as_str().cmp(path) {
                        std::cmp::Ordering::Equal if same => ASKED,
                        std::cmp::Ordering::Greater if same => NEXT,
                        _ => EARLIER,
                    }
                }
            };
            let wanted: Vec<_> = missing
                .into_iter()
                .map(|chapter| {
                    let priority = priority(&chapter);
                    (chapter, priority)
                })
                .collect();
            let rows = rows_of(&wanted, &self.policies().await?, &self.voices().await?);
            let batch = enqueue_rows(rows, revision, false);
            let queued: u64 = self.db.batch(batch).await?.iter().sum();
            if self.state().await?.policy_revision == revision {
                return Ok(queued);
            }
        }
    }

    /// The jobs that a change of the settings starts: the chapters with audio, or
    /// waiting for it, whose default voice is another one than before. They are
    /// written with the change itself, because nothing finds them later.
    pub async fn revoice(
        &self,
        scope: (Option<&str>, Option<&str>),
        before: (&Policies, &Voices),
        after: (&Policies, &Voices),
    ) -> Result<Vec<serde_json::Value>, String> {
        let made: Vec<Wanted> = self
            .db
            .rows(statement("audio_made").bind(scope.0).bind(scope.1))
            .await?;
        let resolve = |(policies, voices): (&Policies, &Voices), chapter: &Wanted| {
            let voice = default_voice(voices, &chapter.book_slug, &chapter.rendition);
            policies.of(&chapter.book_slug, &chapter.rendition).resolve(
                &chapter.lang,
                &chapter.rel_path,
                voice.as_deref(),
            )
        };
        let changed: Vec<_> = made
            .into_iter()
            .filter(|chapter| resolve(before, chapter) != resolve(after, chapter))
            .map(|chapter| (chapter, 0))
            .collect();
        Ok(rows_of(&changed, after.0, after.1))
    }

    // ── The switch ───────────────────────────────────────────────────────────

    /// Whether audio is made for `book`. An unknown book has none.
    pub(super) async fn is_audio_on(&self, book: &str) -> Result<bool, String> {
        let row: Option<(bool,)> = self.db.row(statement("audio_on").bind(book)).await?;
        Ok(row.is_some_and(|(on,)| on))
    }

    /// Switch the audio of `book`. On queues every chapter without audio, `first`
    /// at the head, and what failed once more; off drops the work that is not
    /// finished. Ready audio stays either way. The devices learn of the switch with
    /// the next manifest. A choice older than the last one is dropped: it waited on
    /// a device without a network.
    pub(super) async fn switch_audio(
        &self,
        book: &str,
        on: bool,
        first: Option<ChapterOf<'_>>,
        at: i64,
    ) -> Result<(), String> {
        let choice = |name| statement(name).bind(book).bind(on).bind(at);
        let changes = self
            .db
            .batch(vec![
                choice("audio_switch_epoch"),
                choice("audio_switch"),
                statement("audio_drop_unfinished").bind(book),
                statement("audio_retry").bind(book).bind(at),
            ])
            .await?;
        // A later choice may switch it off again before this: then nothing is
        // queued, as each statement of the queue proves that the audio is on.
        if on && changes[1] == 1 {
            self.queue_from(Some(book), first).await?;
        }
        Ok(())
    }

    // ── The queue ────────────────────────────────────────────────────────────

    /// Ask for a voice of a chapter, and let the rest of its book come next.
    pub(super) async fn ask_for_speech(
        &self,
        row: &ChapterRecord,
        recipe: &Recipe,
    ) -> Result<(), String> {
        let Some(script) = &row.speech_hash else {
            return Err("There is nothing to read aloud in this chapter".into());
        };
        loop {
            if !self.is_audio_on(&row.book_slug).await? {
                return Err("Audio is off for this book. Turn it on to make audio.".into());
            }
            let read = self.policy(&row.book_slug, &row.rendition).await?;
            let voice = read.voice.as_deref();
            let options = read.policy.effective(&row.lang, &row.rel_path).options;
            if !options
                .available_voices(&row.lang, voice)
                .contains(&recipe.voice)
                || options.recipe(&recipe.voice) != *recipe
            {
                return Err("Voice policy changed; reload this book".into());
            }
            let is_default = options.default_for(&row.lang, voice) == recipe.voice;
            let (profile, encoded) = if is_default {
                (DEFAULT.to_owned(), options.resolve(&row.lang, voice))
            } else {
                (recipe.id(), recipe.encode())
            };
            if is_default {
                let made = statement("audio_is_made")
                    .chapter(&row.book_slug, &row.rendition, &row.lang, &row.rel_path)
                    .bind(script)
                    .bind(&encoded);
                if self.db.row::<(i64,)>(made).await?.is_some() {
                    return Ok(());
                }
            }
            let asked = json!([
                row.book_slug,
                row.rendition,
                row.lang,
                row.rel_path,
                profile,
                encoded,
                script,
                ASKED,
                0
            ]);
            let mut batch = enqueue_rows([asked], read.revision, false);
            batch.push(
                statement("job_promote_book")
                    .bind(&row.book_slug)
                    .bind(SAME_BOOK),
            );
            self.db.batch(batch).await?;
            if self.state().await?.policy_revision == read.revision {
                return Ok(());
            }
        }
    }

    /// Take the next job: what a reader waits for first, then by priority and
    /// age. One statement selects and marks it, so two workers never get the same
    /// one. `asked` takes only what a reader waits for.
    pub async fn claim_job(&self, asked: bool) -> Result<Option<SpeechJob>, String> {
        let claim = statement("job_claim")
            .bind(random_token()?)
            .bind(now_millis())
            .bind(asked);
        let Some(mut job): Option<SpeechJob> = self.db.returning(claim).await? else {
            return Ok(None);
        };
        if job.is_default() {
            // The settings may have changed since it was queued.
            job.recipe = self.default_recipe(&job).await?.1;
        }
        Ok(Some(job))
    }

    /// The default voice of the job's chapter, and the revision of the settings
    /// that say so.
    async fn default_recipe(&self, job: &SpeechJob) -> Result<(i64, String), String> {
        let read = self.policy(&job.book_slug, &job.rendition).await?;
        let recipe = read
            .policy
            .resolve(&job.lang, &job.rel_path, read.voice.as_deref());
        Ok((read.revision, recipe))
    }

    /// Keep a claimed job. `false` means that it is lost: the audio was switched
    /// off, the chapter says something else, or another worker has it.
    pub async fn renew_job(&self, job: &SpeechJob) -> Result<bool, String> {
        let renew = job.claim("job_renew").bind(now_millis());
        Ok(self.db.execute(renew).await? == 1)
    }

    /// Record the audio and marks of a claimed job. `false` means that nothing
    /// changed: the job is another worker's now, or its script or settings are
    /// not wanted any more. An error when the objects are not registered any
    /// more: the job runs again when its lease ends.
    pub async fn finish_job(
        &self,
        job: &SpeechJob,
        audio: &str,
        marks: &str,
    ) -> Result<bool, String> {
        loop {
            let (revision, default) = self.default_recipe(job).await?;
            if job.is_default() && default != job.recipe {
                self.db.execute(job.claim("job_release")).await?;
                return Ok(false);
            }
            let claim = |name| job.claim(name).bind(revision);
            let mut batch = vec![objects_fence(&[audio, marks])];
            if job.is_default() {
                batch.push(
                    claim("job_finish_chapter")
                        .bind(audio)
                        .bind(marks)
                        .bind(&job.recipe),
                );
                batch.push(claim("job_finish_epoch"));
                batch.push(claim("job_finish_default"));
            } else {
                batch.push(claim("job_finish_epoch"));
                batch.push(
                    claim("job_finish_variant")
                        .bind(audio)
                        .bind(marks)
                        .bind(now_millis()),
                );
            }
            batch.push(statement("objects_fence_end"));
            let changes = self.db.batch(batch).await?;
            if changes[0] == 0 {
                return Err(OBJECTS_GONE.into());
            }
            if changes[changes.len() - 2] == 1 {
                return Ok(true);
            }
            // Only another revision is a reason to try again.
            if self.state().await?.policy_revision == revision {
                return Ok(false);
            }
        }
    }

    /// Record that a claimed job failed. It runs again until its attempts are
    /// used up.
    pub async fn fail_job(&self, job: &SpeechJob, error: &str) -> Result<(), String> {
        let attempts = if job.automatic {
            ATTEMPTS
        } else {
            ASKED_ATTEMPTS
        };
        tracing::debug!(attempt = job.attempts, attempts, "speech job failed");
        let fail = job
            .claim("job_fail")
            .bind(error)
            .bind(attempts)
            .bind(now_millis());
        self.db.execute(fail).await.map(|_| ())
    }

    /// Give each chapter whose audio failed one more attempt once it has rested
    /// for `min_age_ms`. An outage of the provider exhausts every attempt within
    /// seconds; without this, whole books stay silent until somebody asks. What
    /// was queued more than `max_age_ms` ago, and what somebody asked for, is left
    /// to an explicit retry.
    pub async fn revive_jobs(&self, min_age_ms: i64, max_age_ms: i64) -> Result<u64, String> {
        let now = now_millis();
        let revive = statement("job_revive")
            .bind(ATTEMPTS)
            .bind(now - min_age_ms)
            .bind(now - max_age_ms);
        self.db.execute(revive).await
    }

    /// Queue failed jobs again, of one book or of all.
    pub async fn retry_jobs(&self, book: Option<&str>) -> Result<u64, String> {
        self.db.execute(statement("job_retry").bind(book)).await
    }

    /// Record audio that a request made itself. Only for a chapter that still has
    /// the script it was made from and no audio at all, in a book whose audio is
    /// on, and with settings that still ask for the voice. `false` when nothing was written: the result is
    /// stale, or a concurrent synthesis was first and its pair should be served,
    /// so audio and marks stay consistent. An error when the objects are not
    /// registered any more: the work has to be done again.
    pub(super) async fn bake_audio(&self, bake: &AudioBake<'_>) -> Result<bool, String> {
        loop {
            let read = self.policy(bake.book_slug, bake.rendition).await?;
            let options = read.policy.effective(bake.lang, bake.rel_path).options;
            if (bake.voice.starts_with("speech-v1:") || options != Default::default())
                && options.resolve(bake.lang, read.voice.as_deref()) != bake.voice
            {
                return Ok(false);
            }
            let key = |name| {
                statement(name)
                    .chapter(bake.book_slug, bake.rendition, bake.lang, bake.rel_path)
                    .bind(bake.speech_hash)
                    .bind(bake.voice)
                    .bind(read.revision)
            };
            let changes = self
                .db
                .batch(vec![
                    objects_fence(&[bake.audio_hash, bake.marks_hash]),
                    key("audio_bake_epoch"),
                    key("audio_bake")
                        .bind(bake.audio_hash)
                        .bind(bake.marks_hash),
                    key("audio_bake_job"),
                    statement("objects_fence_end"),
                ])
                .await?;
            if changes[0] == 0 {
                return Err(OBJECTS_GONE.into());
            }
            if changes[2] > 0 {
                return Ok(true);
            }
            if self.state().await?.policy_revision == read.revision {
                return Ok(false);
            }
        }
    }

    /// `/api/speech-preparation`: the pause, and how far the books are whose
    /// audio is on.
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
        Ok(json!({
            "paused": paused, "total": total, "ready": ready, "running": running,
            "failed": failed, "waiting": (total - ready - running - failed).max(0),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::super::content::ContentStore;
    use super::super::publish::Changes;
    use super::super::testing::{Fixture, chapter};
    use super::*;
    use crate::speech::SpeechConfig;

    const HOUR: i64 = 3_600_000;
    const BELLA: &str = "kokoro:af_bella";
    const HEART: &str = "kokoro:af_heart";
    const BOTH: &str = r#"{"voices":["kokoro:af_heart","kokoro:af_bella"]}"#;

    async fn open(config: &str) -> (Fixture, ChapterRecord) {
        let store = Fixture::new().await;
        store.book("b").await;
        let row = store.chapter(&chapter("b", "22.md", "one", "Hello")).await;
        store.configure("b", config).await;
        (store, row)
    }

    /// A book with a queued job for each of these chapters.
    async fn queued(paths: &[&str]) -> Fixture {
        let store = Fixture::new().await;
        store.book("b").await;
        for path in paths {
            store.chapter(&chapter("b", path, "h", path)).await;
        }
        let count = store.queue_missing(None).await.unwrap();
        assert_eq!(count, paths.len() as u64);
        store
    }

    async fn recipe(store: &Fixture, row: &ChapterRecord, voice: &str) -> Recipe {
        let policy = store.speech_policy("b", "text").await.unwrap();
        let options = policy.effective(&row.lang, &row.rel_path).options;
        options.recipe(voice)
    }

    async fn claim(store: &SqliteStore) -> Option<SpeechJob> {
        store.claim_job(false).await.unwrap()
    }

    async fn finish(store: &Fixture, job: &SpeechJob, name: &str) -> bool {
        let (audio, marks) = (format!("{name}-audio"), format!("{name}-marks"));
        store.registered(&[&audio, &marks]).await;
        store.finish_job(job, &audio, &marks).await.unwrap()
    }

    async fn canonical(store: &Fixture, path: &str) -> (Option<String>, Option<String>) {
        let row = store.row("b", path).await;
        (row.audio_hash, row.audio_voice)
    }

    /// (path, profile is the default one, status, priority)
    async fn jobs(store: &Fixture) -> Vec<(String, bool, String, i64)> {
        sqlx::query_as(
            "SELECT rel_path, profile = '', status, priority FROM speech_jobs
             ORDER BY rel_path, profile",
        )
        .fetch_all(store.db().pool())
        .await
        .unwrap()
    }

    async fn status(store: &Fixture, path: &str) -> Option<String> {
        let jobs = jobs(store).await.into_iter();
        let mut jobs = jobs.filter(|job| job.0 == path).map(|job| job.2);
        jobs.next()
    }

    async fn root(store: &Fixture) -> Option<String> {
        store.manifest_root().await.unwrap()
    }

    #[tokio::test]
    async fn workers_that_claim_at_once_get_different_jobs() {
        let paths: Vec<String> = (0..12).map(|n| format!("{n:02}.md")).collect();
        let store = queued(&paths.iter().map(String::as_str).collect::<Vec<_>>()).await;
        let mut workers = Vec::new();
        for _ in 0..4 {
            let worker = store.reopen().await;
            workers.push(tokio::spawn(async move {
                let mut claimed = Vec::new();
                while let Some(job) = claim(&worker).await {
                    claimed.push(job.rel_path);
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
    async fn an_unchanged_library_is_not_written() {
        let store = queued(&["done.md", "failed.md", "waiting.md"]).await;
        let job = claim(&store).await.unwrap();
        assert!(finish(&store, &job, "good").await);
        store.set_priority("failed.md", 1).await;
        for _ in 0..ATTEMPTS {
            let job = claim(&store).await.unwrap();
            assert_eq!(job.rel_path, "failed.md");
            store.fail_job(&job, "no voice").await.unwrap();
        }
        assert_eq!(status(&store, "failed.md").await.as_deref(), Some("failed"));
        let mut watch = store.db().watch().await.unwrap();
        assert_eq!(store.queue_missing(None).await.unwrap(), 0);
        let restarted = store.reopen().await;
        assert_eq!(restarted.queue_missing(None).await.unwrap(), 0);
        assert!(!watch.changed().await.unwrap());
    }

    #[tokio::test]
    async fn a_worker_whose_lease_ended_changes_nothing() {
        let (store, row) = open(BOTH).await;
        let bella = recipe(&store, &row, BELLA).await;
        store.queue_speech(&row, &bella).await.unwrap();
        store.queue_speech(&row, &bella).await.unwrap();
        let first = claim(&store).await.unwrap();
        assert!(claim(&store).await.is_none());
        assert!(store.renew_job(&first).await.unwrap());
        assert!(claim(&store).await.is_none());
        store.end_leases().await;
        let second = claim(&store).await.unwrap();
        assert!(second.attempts > first.attempts);
        let before = root(&store).await;
        assert!(!finish(&store, &first, "late").await);
        // Its renewal does not extend the lease of the other worker.
        assert!(!store.renew_job(&first).await.unwrap(), "it is lost");
        store.fail_job(&first, "late").await.unwrap();
        assert_eq!(root(&store).await, before);
        assert!(finish(&store, &second, "good").await);
        assert_ne!(root(&store).await, before);
        let assets = store.speech_assets(Some("b")).await.unwrap();
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].audio_hash.as_deref(), Some("good-audio"));
        // Another voice than the default one never replaces the chapter's audio.
        assert_eq!(canonical(&store, "22.md").await, (None, None));
        // A finished variant is not made again.
        store.queue_speech(&row, &bella).await.unwrap();
        assert!(claim(&store).await.is_none());
    }

    #[tokio::test]
    async fn a_result_whose_objects_were_collected_is_made_again() {
        let (store, row) = open(BOTH).await;
        let heart = recipe(&store, &row, HEART).await;
        store.queue_speech(&row, &heart).await.unwrap();
        let job = claim(&store).await.unwrap();
        let before = root(&store).await;
        // The worker was suspended until its objects were due.
        store.registered(&["late-audio", "late-marks"]).await;
        store.condemn_assets().await;
        let late = async || store.finish_job(&job, "late-audio", "late-marks").await;
        assert!(late().await.is_err());
        sqlx::raw_sql("DELETE FROM assets WHERE content_hash = 'late-marks'")
            .execute(store.db().pool())
            .await
            .unwrap();
        assert!(late().await.is_err());
        assert_eq!(canonical(&store, "22.md").await, (None, None));
        assert_eq!(root(&store).await, before);
        store.end_leases().await;
        let again = claim(&store).await.unwrap();
        assert!(finish(&store, &again, "good").await);
        let made = (Some("good-audio".into()), Some(heart.encode()));
        assert_eq!(canonical(&store, "22.md").await, made);
        assert!(jobs(&store).await.is_empty());
    }

    #[tokio::test]
    async fn variants_keep_their_objects_and_go_with_their_script() {
        let (store, mut row) = open(BOTH).await;
        let bella = recipe(&store, &row, BELLA).await;
        store.queue_speech(&row, &bella).await.unwrap();
        let job = claim(&store).await.unwrap();
        let audio = store.put_blob(vec![1], "audio/x-caf").await.unwrap();
        let marks = store.put_blob(vec![2], "application/json").await.unwrap();
        assert!(store.finish_job(&job, &audio, &marks).await.unwrap());
        let collect = async || {
            store.age_assets().await;
            let lease = store.lease().await.unwrap();
            let grace = std::time::Duration::from_secs(60);
            store.collect_garbage(&lease, grace).await.unwrap();
            store.release(lease).await.unwrap();
            store.get_asset(&audio).await.unwrap().is_some()
        };
        assert!(collect().await);
        // An edit that changes nothing spoken keeps the voice.
        row.content_hash = "two".into();
        row.markdown = Some("**Hello**".into());
        store.chapter(&row).await;
        assert_eq!(store.speech_assets(None).await.unwrap().len(), 1);
        row.content_hash = "three".into();
        row.markdown = Some("Goodbye".into());
        store.chapter(&row).await;
        assert!(store.speech_assets(None).await.unwrap().is_empty());
        assert!(!collect().await);
    }

    #[tokio::test]
    async fn an_edit_ends_the_work_only_when_it_changes_what_is_said() {
        let store = queued(&["00.md", "01.md"]).await;
        let first = claim(&store).await.unwrap();
        let second = claim(&store).await.unwrap();
        let edit = async |path: &str, text: &str| {
            let hash = format!("edit-{text}");
            store.chapter(&chapter("b", path, &hash, text)).await;
        };
        edit("00.md", "*00.md*").await;
        assert!(finish(&store, &first, "same").await);
        assert!(canonical(&store, "00.md").await.0.is_some());
        edit("01.md", "Another text").await;
        assert!(!finish(&store, &second, "old").await);
        assert_eq!(canonical(&store, "01.md").await, (None, None));
        // The publish of the new text asks for its audio.
        assert_eq!(store.queue_missing(None).await.unwrap(), 1);
        let job = claim(&store).await.unwrap();
        assert_ne!(job.speech_hash, second.speech_hash);
        assert!(finish(&store, &job, "new").await);
        assert_eq!(store.queue_missing(None).await.unwrap(), 0);
        // New narration of a table is another script under the same text: the
        // old audio plays until the new one is made.
        let script = (
            "b".into(),
            "text".into(),
            "en".into(),
            "00.md".into(),
            Some("other".into()),
        );
        store
            .apply(Changes {
                scripts: vec![script],
                ..Default::default()
            })
            .await;
        assert!(canonical(&store, "00.md").await.0.is_some());
        assert_eq!(store.queue_missing(None).await.unwrap(), 1);
    }

    #[tokio::test]
    async fn a_result_for_a_removed_voice_is_refused() {
        let (store, row) = open(BOTH).await;
        let bella = recipe(&store, &row, BELLA).await;
        store.queue_speech(&row, &bella).await.unwrap();
        let job = claim(&store).await.unwrap();
        store
            .configure("b", r#"{"voices":["kokoro:af_heart"]}"#)
            .await;
        assert!(store.queue_speech(&row, &bella).await.is_err());
        assert!(!finish(&store, &job, "old").await);
        assert!(store.speech_assets(None).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_setting_that_does_not_concern_a_job_does_not_stop_it() {
        let (store, row) = open(BOTH).await;
        let heart = recipe(&store, &row, HEART).await;
        store.queue_speech(&row, &heart).await.unwrap();
        let job = claim(&store).await.unwrap();
        // The revision moves while the job runs; its recipe is still wanted.
        let other: SpeechConfig = serde_json::from_str(r#"{"bitrate_kbps":128}"#).unwrap();
        store
            .set_speech_scope(Some("b"), Some("text"), Some("en/23.md"), &other)
            .await
            .unwrap();
        assert!(finish(&store, &job, "good").await);
        // The default voice becomes the chapter's own audio.
        let baked = (Some("good-audio".into()), Some(heart.encode()));
        assert_eq!(canonical(&store, "22.md").await, baked);
    }

    #[tokio::test]
    async fn a_result_for_an_older_default_voice_is_made_again_with_the_new_one() {
        let (store, _) = open(r#"{"default_voice":"kokoro:af_heart"}"#).await;
        assert_eq!(store.queue_missing(None).await.unwrap(), 1);
        let job = claim(&store).await.unwrap();
        store
            .configure("b", r#"{"default_voice":"kokoro:af_bella"}"#)
            .await;
        assert!(!finish(&store, &job, "heart").await);
        assert_eq!(status(&store, "22.md").await.as_deref(), Some("queued"));
        let job = claim(&store).await.unwrap();
        assert_eq!(Recipe::decode(&job.recipe).unwrap().voice, BELLA);
        assert!(finish(&store, &job, "bella").await);
        // Audio of the old voice plays until the new one is there.
        store
            .configure("b", r#"{"default_voice":"kokoro:af_heart"}"#)
            .await;
        assert_eq!(status(&store, "22.md").await.as_deref(), Some("queued"));
        let playing = canonical(&store, "22.md").await.0;
        assert_eq!(playing.as_deref(), Some("bella-audio"));
        // A setting that leaves the voice as it is starts nothing.
        let job = claim(&store).await.unwrap();
        assert!(finish(&store, &job, "heart").await);
        store
            .configure(
                "b",
                r#"{"default_voice":"kokoro:af_heart","voices":["kokoro:af_heart","kokoro:af_bella"]}"#,
            )
            .await;
        assert!(jobs(&store).await.is_empty());
    }

    #[tokio::test]
    async fn an_article_setting_removes_only_its_own_variants() {
        let (store, row) = open(BOTH).await;
        let sibling = store
            .chapter(&chapter("b", "23.md", "source", "Sibling"))
            .await;
        for chapter in [&row, &sibling] {
            let bella = recipe(&store, chapter, BELLA).await;
            store.queue_speech(chapter, &bella).await.unwrap();
            let job = claim(&store).await.unwrap();
            assert!(finish(&store, &job, "good").await);
        }
        let article: SpeechConfig = serde_json::from_str(r#"{"bitrate_kbps":128}"#).unwrap();
        let before = root(&store).await;
        let set = async |config: &SpeechConfig| {
            store
                .set_speech_scope(Some("b"), Some("text"), Some("en/22.md"), config)
                .await
                .unwrap();
        };
        let bella = recipe(&store, &row, BELLA).await;
        set(&article).await;
        assert_ne!(root(&store).await, before);
        let assets = store.speech_assets(None).await.unwrap();
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].rel_path, "23.md");
        // The same setting again changes nothing.
        let before = root(&store).await;
        set(&article).await;
        assert_eq!(root(&store).await, before);
        // Audio of the previous setting is neither asked for nor recorded.
        assert!(store.queue_speech(&row, &bella).await.is_err());
        store.registered(&["stale-audio", "stale-marks"]).await;
        let mut old = recipe(&store, &row, HEART).await;
        old.bitrate_kbps = 64;
        let stale = AudioBake {
            book_slug: "b",
            rendition: "text",
            lang: "en",
            rel_path: "22.md",
            speech_hash: row.speech_hash.as_deref().unwrap(),
            voice: &old.encode(),
            audio_hash: "stale-audio",
            marks_hash: "stale-marks",
        };
        assert!(!store.set_chapter_audio(&stale).await.unwrap());
        let changed = recipe(&store, &row, BELLA).await;
        assert_eq!(changed.bitrate_kbps, 128);
        store.queue_speech(&row, &changed).await.unwrap();
        let job = claim(&store).await.unwrap();
        // A setting of the whole library reaches every variant.
        let faster: SpeechConfig = serde_json::from_str(r#"{"speed_percent":110}"#).unwrap();
        store
            .set_speech_scope(None, None, None, &faster)
            .await
            .unwrap();
        assert!(!finish(&store, &job, "old").await);
        assert!(store.speech_assets(None).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_encoding_setting_keeps_the_voice_of_the_rendition() {
        let store = Fixture::new().await;
        store.book_with_voice("b", Some("en-US-GuyNeural")).await;
        let row = store.chapter(&chapter("b", "22.md", "s", "Hello")).await;
        store.configure("b", r#"{"bitrate_kbps":128}"#).await;
        let guy = recipe(&store, &row, "en-US-GuyNeural").await;
        store.queue_speech(&row, &guy).await.unwrap();
        let job = claim(&store).await.unwrap();
        assert!(finish(&store, &job, "good").await);
        assert_eq!(canonical(&store, "22.md").await.1, Some(guy.encode()));
        // The same setting for the whole book wants the same recipe.
        let book: SpeechConfig = serde_json::from_str(r#"{"bitrate_kbps":128}"#).unwrap();
        store
            .set_speech_scope(Some("b"), None, None, &book)
            .await
            .unwrap();
        assert!(jobs(&store).await.is_empty());
    }

    #[tokio::test]
    async fn settings_changed_at_once_are_both_kept() {
        let (store, _) = open(BOTH).await;
        let other = store.reopen().await;
        let options: SpeechConfig = serde_json::from_str(r#"{"bitrate_kbps":128}"#).unwrap();
        let set = async |store: &SqliteStore, path: &str| {
            store
                .set_speech_scope(Some("b"), Some("text"), Some(path), &options)
                .await
        };
        let before = store.state().await.unwrap().policy_revision;
        let (first, second) = tokio::join!(set(&store, "en/1.md"), set(&other, "en/2.md"));
        first.and(second).unwrap();
        let config = store.speech_config("b", "text").await.unwrap();
        assert_eq!(config.chapters.len(), 2);
        assert_eq!(store.state().await.unwrap().policy_revision, before + 2);
    }

    #[tokio::test]
    async fn a_pause_stops_only_what_nobody_waits_for() {
        let (store, row) = open(BOTH).await;
        store.queue_missing(None).await.unwrap();
        assert!(store.claim_job(true).await.unwrap().is_none());
        store.preparation_status(Some(true)).await.unwrap();
        assert!(claim(&store).await.is_none());
        let heart = recipe(&store, &row, HEART).await;
        store.queue_speech(&row, &heart).await.unwrap();
        let job = store.claim_job(true).await.unwrap().unwrap();
        // Whoever asked sees the first failure, and may ask again.
        store.fail_job(&job, "no voice").await.unwrap();
        store.preparation_status(Some(false)).await.unwrap();
        assert!(claim(&store).await.is_none());
        let count = async |name: &str| store.preparation_status(None).await.unwrap()[name].clone();
        assert_eq!(
            (count("failed").await, count("ready").await),
            (1.into(), 0.into())
        );
        assert_eq!(store.queue_missing(None).await.unwrap(), 0);
        store.queue_speech(&row, &heart).await.unwrap();
        let job = claim(&store).await.unwrap();
        assert!(finish(&store, &job, "good").await);
        assert_eq!(
            (count("failed").await, count("ready").await),
            (0.into(), 1.into())
        );
    }

    #[tokio::test]
    async fn failed_jobs_get_one_more_attempt_after_resting() {
        let store = queued(&["00.md", "01.md"]).await;
        let now = now_millis();
        for (path, enqueued) in [("00.md", now - 3 * HOUR), ("01.md", now - 9 * 24 * HOUR)] {
            sqlx::query(
                "UPDATE speech_jobs SET status = 'failed', attempts = 4, error = 'edge 403',
                     finished_at = ?2, enqueued_at = ?3 WHERE rel_path = ?1",
            )
            .bind(path)
            .bind(now - 2 * HOUR)
            .bind(enqueued)
            .execute(store.db().pool())
            .await
            .unwrap();
        }
        let revive = || store.revive_jobs(HOUR, 7 * 24 * HOUR);
        // What a reader asked for failed before their eyes, and is theirs to repeat.
        let asked = async |asked: bool| {
            sqlx::query("UPDATE speech_jobs SET automatic = ?1 WHERE rel_path = '00.md'")
                .bind(!asked)
                .execute(store.db().pool())
                .await
                .unwrap();
        };
        asked(true).await;
        assert_eq!(revive().await.unwrap(), 0);
        asked(false).await;
        assert_eq!(revive().await.unwrap(), 1);
        assert_eq!(status(&store, "00.md").await.as_deref(), Some("queued"));
        assert_eq!(status(&store, "01.md").await.as_deref(), Some("failed"));
        // One attempt is left, and a fresh failure has to rest again.
        let job = claim(&store).await.unwrap();
        assert_eq!(job.attempts, ATTEMPTS);
        store.fail_job(&job, "edge 403").await.unwrap();
        assert_eq!(status(&store, "00.md").await.as_deref(), Some("failed"));
        assert_eq!(revive().await.unwrap(), 0);
        assert_eq!(store.retry_jobs(Some("b")).await.unwrap(), 2);
    }

    #[tokio::test]
    async fn audio_is_recorded_only_for_the_script_and_voice_it_was_made_from() {
        let store = queued(&["00.md"]).await;
        store.registered(&["a0", "a1", "a2", "a3", "a4"]).await;
        let script = store.row("b", "00.md").await.speech_hash.unwrap();
        let bake = async |speech_hash: &str, voice: &str, audio: &str| {
            store
                .set_chapter_audio(&AudioBake {
                    book_slug: "b",
                    rendition: "text",
                    lang: "en",
                    rel_path: "00.md",
                    speech_hash,
                    voice,
                    audio_hash: audio,
                    marks_hash: audio,
                })
                .await
        };
        let recipes = "SELECT recipe FROM speech_jobs";
        let voice: String = sqlx::query_scalar(recipes)
            .fetch_one(store.db().pool())
            .await
            .unwrap();
        let before = root(&store).await;
        assert!(!bake("old", &voice, "a0").await.unwrap());
        assert_eq!(canonical(&store, "00.md").await, (None, None));
        assert_eq!(root(&store).await, before);
        // The audio of the book was switched off during the synthesis.
        store.sql("UPDATE books SET audio_on = 0").await;
        assert!(!bake(&script, &voice, "a0").await.unwrap());
        assert_eq!(canonical(&store, "00.md").await, (None, None));
        assert_eq!(root(&store).await, before);
        store.sql("UPDATE books SET audio_on = 1").await;
        assert!(bake(&script, &voice, "a1").await.unwrap());
        // Nothing is left to do for the queue.
        assert!(jobs(&store).await.is_empty());
        let baked = root(&store).await;
        assert_ne!(baked, before, "the manifest lists the audio");
        // The first recording stays, whatever voice a late one has.
        for late in [voice.as_str(), "v2"] {
            assert!(!bake(&script, late, "a2").await.unwrap());
        }
        assert_eq!(root(&store).await, baked);
        let made = (Some("a1".into()), Some(voice.clone()));
        assert_eq!(canonical(&store, "00.md").await, made);
        // A late one of another voice leaves the job for the voice of now.
        let forget = "UPDATE chapters SET audio_hash = NULL, marks_hash = NULL,
                          audio_voice = NULL, audio_speech_hash = NULL";
        store.sql(forget).await;
        assert_eq!(store.queue_missing(None).await.unwrap(), 1);
        assert!(bake(&script, "v2", "a3").await.unwrap());
        assert_eq!(jobs(&store).await.len(), 1);
        // Collected before it was recorded: an error, so the work runs again.
        store.sql(forget).await;
        store.condemn_assets().await;
        let baked = root(&store).await;
        assert!(bake(&script, &voice, "a4").await.is_err());
        assert!(store.replace_audio_hash("a3", "a4").await.is_err());
        assert_eq!(canonical(&store, "00.md").await, (None, None));
        assert_eq!(root(&store).await, baked);
    }

    #[tokio::test]
    async fn a_worker_does_not_replace_what_a_request_recorded() {
        let store = queued(&["00.md"]).await;
        let job = claim(&store).await.unwrap();
        store.bake("b", "00.md", &job.recipe).await;
        assert!(finish(&store, &job, "second").await, "the job is done");
        let kept = (Some("baked-audio".into()), Some(job.recipe));
        assert_eq!(canonical(&store, "00.md").await, kept);
        assert!(jobs(&store).await.is_empty());
    }

    #[tokio::test]
    async fn a_backfill_looks_again_before_it_queues() {
        let store = queued(&["00.md"]).await;
        store.sql("DELETE FROM speech_jobs").await;
        let missing = store
            .db
            .rows(statement("audio_missing").bind(None::<String>));
        let missing: Vec<Wanted> = missing.await.unwrap();
        let wanted: Vec<_> = missing.into_iter().map(|chapter| (chapter, 0)).collect();
        let (policies, voices) = (store.policies().await, store.voices().await);
        let rows = rows_of(&wanted, &policies.unwrap(), &voices.unwrap());
        let voice = rows[0][5].as_str().unwrap().to_owned();
        let revision = store.state().await.unwrap().policy_revision;
        let queue = async || {
            let batch = enqueue_rows(rows.clone(), revision, false);
            store.db.batch(batch).await.unwrap()
        };
        // Somebody else was faster.
        store.bake("b", "00.md", &voice).await;
        assert_eq!(queue().await, [0]);
        store.bake("b", "00.md", "another voice").await;
        assert_eq!(queue().await, [1]);
    }

    #[tokio::test]
    async fn the_last_choice_decides_however_the_requests_arrive() {
        let store = queued(&["00.md", "01.md", "02.md"]).await;
        let other = store.reopen().await;
        for round in 0..40 {
            let at = 1000 * (round + 1);
            // One device switches on, and another one switches off a moment later.
            let (on, off) = tokio::join!(
                store.set_audio("b", true, None, Some(at)),
                other.set_audio("b", false, None, Some(at + 1)),
            );
            on.and(off).unwrap();
            assert!(!store.audio_on("b").await.unwrap());
            assert!(jobs(&store).await.is_empty(), "round {round}");
        }
        // A choice that lost gives nothing another try.
        store
            .set_audio("b", true, None, Some(50_000))
            .await
            .unwrap();
        store.sql("UPDATE speech_jobs SET status = 'failed'").await;
        let before = root(&store).await;
        store
            .set_audio("b", true, None, Some(49_000))
            .await
            .unwrap();
        assert!(jobs(&store).await.iter().all(|job| job.2 == "failed"));
        assert_eq!(root(&store).await, before);
    }

    #[tokio::test]
    async fn a_job_of_a_book_that_is_off_is_not_done() {
        let store = queued(&["00.md", "01.md"]).await;
        let job = claim(&store).await.unwrap();
        let before = root(&store).await;
        // The switch drops its jobs, so only a job that slipped in gets here.
        store.sql("UPDATE books SET audio_on = 0").await;
        assert!(claim(&store).await.is_none());
        assert!(!store.renew_job(&job).await.unwrap());
        assert!(!finish(&store, &job, "late").await);
        assert_eq!(canonical(&store, "00.md").await, (None, None));
        assert_eq!(root(&store).await, before);
    }

    #[tokio::test]
    async fn a_book_that_is_off_gets_no_work_and_keeps_its_audio() {
        let store = queued(&["00.md", "01.md", "02.md", "03.md"]).await;
        let job = claim(&store).await.unwrap();
        assert!(finish(&store, &job, "good").await);
        let running = claim(&store).await.unwrap();
        let before = root(&store).await;
        store.set_audio("b", false, None, None).await.unwrap();
        assert_ne!(root(&store).await, before, "devices learn of the switch");
        assert!(jobs(&store).await.is_empty());
        assert!(!finish(&store, &running, "late").await);
        assert!(canonical(&store, "00.md").await.0.is_some());
        // Nothing starts work for it: no scan, no setting, no request.
        assert_eq!(store.queue_missing(None).await.unwrap(), 0);
        store
            .configure("b", r#"{"default_voice":"kokoro:af_heart"}"#)
            .await;
        let row = store.row("b", "01.md").await;
        let heart = recipe(&store, &row, HEART).await;
        assert!(store.queue_speech(&row, &heart).await.is_err());
        assert!(jobs(&store).await.is_empty());
        // The same again is no change.
        let before = root(&store).await;
        store.set_audio("b", false, None, None).await.unwrap();
        assert_eq!(root(&store).await, before);
        // On again: from the chapter that the reader has open.
        let first = ("text", "en", "02.md");
        store.set_audio("b", true, Some(first), None).await.unwrap();
        let order: Vec<_> = jobs(&store).await.into_iter().map(|j| (j.0, j.3)).collect();
        let want = [("01.md", EARLIER), ("02.md", ASKED), ("03.md", NEXT)];
        assert_eq!(order, want.map(|(path, n)| (path.to_owned(), n)));
        assert_eq!(claim(&store).await.unwrap().rel_path, "02.md");
        // An unknown book is not switched on.
        store.set_audio("none", true, None, None).await.unwrap();
        assert!(!store.audio_on("none").await.unwrap());
        // A choice that waited on a device loses to a later one.
        let earlier = Some(now_millis() - 60_000);
        store.set_audio("b", false, None, earlier).await.unwrap();
        assert!(store.audio_on("b").await.unwrap());
        // Asked for again: what failed gets another try.
        let failed = "UPDATE speech_jobs SET status = 'failed', attempts = 4";
        sqlx::query(failed)
            .execute(store.db().pool())
            .await
            .unwrap();
        store.set_audio("b", true, None, None).await.unwrap();
        assert!(jobs(&store).await.iter().all(|job| job.2 == "queued"));
    }

    #[tokio::test]
    async fn a_request_brings_the_rest_of_its_book_forward() {
        let (store, _) = open(BOTH).await;
        store.book("other").await;
        store
            .chapter(&chapter("other", "00.md", "h", "Other"))
            .await;
        store.chapter(&chapter("b", "30.md", "h", "Later")).await;
        store.queue_missing(None).await.unwrap();
        let row = store.row("b", "30.md").await;
        let heart = recipe(&store, &row, HEART).await;
        store.queue_speech(&row, &heart).await.unwrap();
        let mut order = Vec::new();
        while let Some(job) = claim(&store).await {
            order.push(format!("{}/{}", job.book_slug, job.rel_path));
        }
        assert_eq!(order, ["b/30.md", "b/22.md", "other/00.md"]);
    }

    #[tokio::test]
    async fn a_chapter_that_says_nothing_has_no_job() {
        let store = Fixture::new().await;
        store.book("b").await;
        let row = store.chapter(&chapter("b", "00.md", "h", "---")).await;
        assert_eq!(row.speech_hash, None);
        assert_eq!(store.queue_missing(None).await.unwrap(), 0);
        let voice = recipe(&store, &row, HEART).await;
        assert!(store.queue_speech(&row, &voice).await.is_err());
        let total = store.preparation_status(None).await.unwrap()["total"].clone();
        assert_eq!(total, 0);
    }
}
