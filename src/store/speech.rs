//! Narration settings and durable voice variants.
//!
//! Settings have one revision. Whatever was decided from them proves in its
//! batch that the revision is still the same, and decides again when it is not.
//! A claim has a renewable lease and is named by its attempt, so a crash or an
//! edit of the source or the settings cannot publish stale audio.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::json;
use sqlx::FromRow;

use super::db::{Statement, lists, statement};
use super::model::ChapterRecord;
use super::sqlite::{OBJECTS_GONE, SqliteStore, now_millis, objects_fence};
use crate::speech::{Generation, Recipe, SpeechConfig, SpeechOverride, SpeechPolicy};

#[derive(Clone, Debug, FromRow, Serialize)]
pub struct SpeechAsset {
    pub book_slug: String,
    pub rendition: String,
    pub lang: String,
    pub rel_path: String,
    pub profile: String,
    pub recipe: String,
    pub content_hash: String,
    pub status: String,
    pub priority: i32,
    pub attempts: i32,
    pub audio_hash: Option<String>,
    pub marks_hash: Option<String>,
    pub audio_size: Option<i64>,
    pub marks_size: Option<i64>,
}

#[derive(FromRow)]
pub struct SpeechSource {
    pub rendition: String,
    pub lang: String,
    pub rel_path: String,
    pub audio_voice: Option<String>,
    pub audio_hash: Option<String>,
    pub marks_hash: Option<String>,
    pub audio_size: Option<i64>,
    pub task_voice: Option<String>,
    pub task_status: Option<String>,
}

/// The settings that apply to one rendition, and when they were read.
pub struct ReadPolicy {
    pub revision: i64,
    pub policy: SpeechPolicy,
    /// The voice outside the policy: the rendition's, the audiobook's, or the
    /// server's.
    pub voice: Option<String>,
}

/// Every stored setting, by (book, rendition).
#[derive(Clone, Default)]
pub struct Policies(HashMap<(String, String), SpeechConfig>);

impl Policies {
    pub fn get(&self, book: &str, rendition: &str) -> SpeechConfig {
        let key = (book.to_owned(), rendition.to_owned());
        self.0.get(&key).cloned().unwrap_or_default()
    }

    pub fn set(&mut self, book: &str, rendition: &str, config: SpeechConfig) {
        self.0
            .insert((book.to_owned(), rendition.to_owned()), config);
    }

    pub fn of(&self, book: &str, rendition: &str) -> SpeechPolicy {
        SpeechPolicy {
            global: self.get("", ""),
            book: self.get(book, ""),
            rendition: self.get(book, rendition),
        }
    }
}

/// A stored variant: its key, and the recipe it was asked for with.
#[derive(FromRow)]
struct Variant {
    book_slug: String,
    rendition: String,
    lang: String,
    rel_path: String,
    profile: String,
    recipe: String,
}

/// (book, rendition, language, path, profile)
pub type VariantKey = (String, String, String, String, String);

impl Variant {
    /// Whether the settings still offer exactly this voice and encoding.
    fn is_wanted(&self, policy: &SpeechPolicy, voice: Option<&str>) -> bool {
        let options = policy.effective(&self.lang, &self.rel_path).options;
        Recipe::decode(&self.recipe).is_ok_and(|recipe| {
            options
                .available_voices(&self.lang, voice)
                .contains(&recipe.voice)
                && options.recipe(&recipe.voice) == recipe
        })
    }
}

impl SpeechAsset {
    fn key(&self, name: &'static str) -> Statement {
        statement(name)
            .chapter(&self.book_slug, &self.rendition, &self.lang, &self.rel_path)
            .bind(&self.profile)
    }
}

/// The voice of a server that sets one for books that name none.
pub fn server_voice() -> Option<String> {
    std::env::var("LIVEVIEW_TTS_VOICE").ok()
}

fn config(text: Option<&str>) -> Result<SpeechConfig, String> {
    serde_json::from_str(text.unwrap_or("{}")).map_err(|error| error.to_string())
}

impl SqliteStore {
    pub(super) async fn policy(&self, book: &str, rendition: &str) -> Result<ReadPolicy, String> {
        type Row = (
            i64,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        );
        let row: Option<Row> = self
            .db
            .row(statement("policy").bind(book).bind(rendition))
            .await?;
        let (revision, library, book, rendition, voice) =
            row.ok_or("the store has no state row")?;
        Ok(ReadPolicy {
            revision,
            policy: SpeechPolicy {
                global: config(library.as_deref())?,
                book: config(book.as_deref())?,
                rendition: config(rendition.as_deref())?,
            },
            voice: voice.or_else(server_voice),
        })
    }

    pub async fn policies(&self) -> Result<Policies, String> {
        let rows: Vec<(String, String, String)> = self.db.rows(statement("policies")).await?;
        rows.into_iter()
            .map(|(book, rendition, text)| Ok(((book, rendition), config(Some(&text))?)))
            .collect::<Result<_, String>>()
            .map(Policies)
    }

    /// The variants that `policies` no longer offer. `voices` has the voice of a
    /// rendition where it differs from the stored one.
    pub async fn unwanted_variants(
        &self,
        book: Option<&str>,
        rendition: Option<&str>,
        policies: &Policies,
        voices: &HashMap<(String, String), Option<String>>,
    ) -> Result<Vec<VariantKey>, String> {
        let variants: Vec<Variant> = self
            .db
            .rows(statement("speech_variants").bind(book).bind(rendition))
            .await?;
        let mut known: HashMap<(String, String), (SpeechPolicy, Option<String>)> = HashMap::new();
        let mut unwanted = Vec::new();
        for variant in variants {
            let key = (variant.book_slug.clone(), variant.rendition.clone());
            if !known.contains_key(&key) {
                let voice = match voices.get(&key) {
                    Some(voice) => voice.clone(),
                    None => self.policy(&key.0, &key.1).await?.voice,
                };
                known.insert(key.clone(), (policies.of(&key.0, &key.1), voice));
            }
            let (policy, voice) = &known[&key];
            if !variant.is_wanted(policy, voice.as_deref()) {
                unwanted.push((
                    variant.book_slug,
                    variant.rendition,
                    variant.lang,
                    variant.rel_path,
                    variant.profile,
                ));
            }
        }
        Ok(unwanted)
    }

    fn prune(&self, unwanted: &[VariantKey], revision: i64) -> Vec<Statement> {
        lists(unwanted.iter().map(|key| json!(key)))
            .into_iter()
            .map(|list| statement("policy_prune").bind(list).bind(revision))
            .collect()
    }

    /// Remove the variants that a request queued under the previous settings
    /// after a change of the settings had listed the unwanted ones.
    pub async fn prune_variants(
        &self,
        book: Option<&str>,
        rendition: Option<&str>,
    ) -> Result<(), String> {
        let revision = self.state().await?.policy_revision;
        let policies = self.policies().await?;
        let unwanted = self
            .unwanted_variants(book, rendition, &policies, &HashMap::new())
            .await?;
        if unwanted.is_empty() {
            return Ok(());
        }
        // If the settings moved again, that change does the same.
        self.db
            .batch(self.prune(&unwanted, revision))
            .await
            .map(|_| ())
    }

    /// Change the settings of the library, a book, a rendition, or one chapter
    /// of a rendition, and remove the variants they no longer offer.
    pub(super) async fn write_speech_scope(
        &self,
        book: Option<&str>,
        rendition: Option<&str>,
        chapter: Option<&str>,
        config: &SpeechConfig,
    ) -> Result<(), String> {
        config.validate()?;
        if (rendition.is_some() && book.is_none()) || (chapter.is_some() && rendition.is_none()) {
            return Err("Invalid speech scope".into());
        }
        let scope = (book.unwrap_or_default(), rendition.unwrap_or_default());
        loop {
            let revision = self.state().await?.policy_revision;
            let mut policies = self.policies().await?;
            let old = policies.get(scope.0, scope.1);
            let mut next = config.clone();
            if let Some(path) = chapter {
                if !config.languages.is_empty() || !config.chapters.is_empty() {
                    return Err("Article settings cannot contain nested overrides".into());
                }
                next = old.clone();
                if config.options == Default::default() {
                    next.chapters.remove(path);
                } else {
                    next.chapters
                        .insert(path.into(), SpeechOverride::Options(config.options.clone()));
                }
            }
            if old == next {
                return Ok(());
            }
            next.validate()?;
            let text = serde_json::to_string(&next).map_err(|e| e.to_string())?;
            policies.set(scope.0, scope.1, next);
            // Only variants whose own recipe changed go: an edit of one article
            // must not discard an entire book.
            let unwanted = self
                .unwanted_variants(book, rendition, &policies, &HashMap::new())
                .await?;
            let mut batch = vec![
                statement("policy_write")
                    .bind(scope.0)
                    .bind(scope.1)
                    .bind(text)
                    .bind(revision),
            ];
            batch.extend(self.prune(&unwanted, revision));
            batch.push(statement("policy_move").bind(revision));
            if self.db.batch(batch).await?.last() == Some(&1) {
                return self.prune_variants(book, rendition).await;
            }
        }
    }

    pub async fn queue_speech_priority(
        &self,
        row: &ChapterRecord,
        recipe: &Recipe,
        priority: i32,
    ) -> Result<(), String> {
        let encoded = recipe.encode();
        loop {
            let read = self.policy(&row.book_slug, &row.rendition).await?;
            let voice = read.voice.as_deref();
            let options = read.policy.effective(&row.lang, &row.rel_path).options;
            if priority < 100 && options.generation != Some(Generation::All) {
                return Ok(());
            }
            if !options
                .available_voices(&row.lang, voice)
                .contains(&recipe.voice)
                || options.recipe(&recipe.voice) != *recipe
            {
                return Err("Voice policy changed; reload this book".into());
            }
            let key = |name| {
                statement(name).chapter(&row.book_slug, &row.rendition, &row.lang, &row.rel_path)
            };
            let known: Option<(bool, Option<String>)> = self
                .db
                .row(key("speech_request").bind(&row.content_hash).bind(&encoded))
                .await?;
            let (baked, task) = known.unwrap_or_default();
            if baked || (priority < 100 && task.is_some()) {
                return Ok(());
            }
            // Reuse an in-flight default instead of generating the same recipe twice.
            let running = task.is_some_and(|status| status == "queued" || status == "running");
            let done =
                if running && options.recipe(&options.default_for(&row.lang, voice)) == *recipe {
                    let promote = key("audio_task_promote")
                        .bind(&row.content_hash)
                        .bind(&encoded)
                        .bind(priority)
                        .bind(read.revision);
                    self.db.execute(promote).await? > 0
                } else {
                    let mut batch = vec![
                        key("speech_enqueue")
                            .bind(recipe.id())
                            .bind(&encoded)
                            .bind(&row.content_hash)
                            .bind(priority)
                            .bind(read.revision),
                    ];
                    if priority >= 100 {
                        batch.push(key("speech_promote").bind(recipe.id()).bind(read.revision));
                    }
                    self.db.batch(batch).await?;
                    self.state().await?.policy_revision == read.revision
                };
            if done {
                return Ok(());
            }
        }
    }

    pub async fn claim_speech(&self, interactive: bool) -> Result<Option<SpeechAsset>, String> {
        let claim = statement("speech_claim")
            .bind(now_millis())
            .bind(interactive);
        let Some(job): Option<SpeechAsset> = self.db.returning(claim).await? else {
            return Ok(None);
        };
        if job.priority < 100 {
            let read = self.policy(&job.book_slug, &job.rendition).await?;
            let options = read.policy.effective(&job.lang, &job.rel_path).options;
            if options.generation != Some(Generation::All) {
                self.db
                    .execute(job.key("speech_drop").bind(job.attempts))
                    .await?;
                return Ok(None);
            }
        }
        Ok(Some(job))
    }

    pub async fn renew_speech(&self, job: &SpeechAsset) -> Result<(), String> {
        let renew = job
            .key("speech_renew")
            .bind(&job.content_hash)
            .bind(job.attempts)
            .bind(now_millis());
        self.db.execute(renew).await.map(|_| ())
    }

    /// Record the result of a claimed job. `false` means that nothing changed:
    /// the job was claimed again, or its source or settings are not wanted now.
    /// An error when the objects are not registered any more: the job stays
    /// claimed until its lease ends, and then runs again.
    pub async fn finish_speech(
        &self,
        job: &SpeechAsset,
        result: Result<(String, String), String>,
    ) -> Result<bool, String> {
        let (audio, marks, error) = match result {
            Ok((audio, marks)) => (Some(audio), Some(marks), None),
            Err(error) => (None, None, Some(error)),
        };
        loop {
            let read = self.policy(&job.book_slug, &job.rendition).await?;
            let default = read
                .policy
                .resolve(&job.lang, &job.rel_path, read.voice.as_deref());
            let claim = |name| {
                job.key(name)
                    .bind(&job.content_hash)
                    .bind(job.attempts)
                    .bind(read.revision)
            };
            let objects: Vec<&str> = [&audio, &marks]
                .into_iter()
                .filter_map(|hash| hash.as_deref())
                .collect();
            let mut batch = vec![objects_fence(&objects)];
            if error.is_none() && default == job.recipe {
                // Keep the canonical representation usable by installed older
                // readers. Personal alternative choices never enter this path.
                batch.push(
                    claim("speech_finish_chapter")
                        .bind(&audio)
                        .bind(&marks)
                        .bind(&job.recipe),
                );
                // The default task of this voice has nothing left to do.
                batch.push(claim("speech_finish_task").bind(&job.recipe));
            }
            batch.push(claim("speech_finish_epoch"));
            batch.push(
                claim("speech_finish")
                    .bind(&audio)
                    .bind(&marks)
                    .bind(&error),
            );
            batch.push(statement("objects_fence_end"));
            let changes = self.db.batch(batch).await?;
            if changes[0] == 0 {
                return Err(OBJECTS_GONE.into());
            }
            if changes[changes.len() - 2] == 1 {
                return Ok(true);
            }
            if self.state().await?.policy_revision == read.revision {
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

    const BELLA: &str = "kokoro:af_bella";
    const HEART: &str = "kokoro:af_heart";
    const BOTH: &str = r#"{"voices":["kokoro:af_heart","kokoro:af_bella"]}"#;

    async fn open(config: &str) -> (Fixture, ChapterRecord) {
        let store = Fixture::new().await;
        store.book("b").await;
        let row = chapter("b", "22.md", "source-one", "Hello");
        store.chapter(&row).await;
        store.configure("b", config).await;
        (store, row)
    }

    async fn recipe(store: &Fixture, row: &ChapterRecord, voice: &str) -> Recipe {
        let policy = store.speech_policy("b", "text").await.unwrap();
        let options = policy.effective(&row.lang, &row.rel_path).options;
        options.recipe(voice)
    }

    async fn made(store: &Fixture, name: &str) -> Result<(String, String), String> {
        let (audio, marks) = (format!("{name}-audio"), format!("{name}-marks"));
        store.registered(&[&audio, &marks]).await;
        Ok((audio, marks))
    }

    async fn canonical(store: &Fixture, path: &str) -> (Option<String>, Option<String>) {
        let row = store.get_chapter("b", "text", "en", path).await;
        let row = row.unwrap().unwrap();
        (row.audio_hash, row.audio_voice)
    }

    async fn pass(store: &Fixture) {
        let mut cursor = Default::default();
        while !store.prepare_speech_page(&mut cursor).await.unwrap() {}
    }

    #[tokio::test]
    async fn a_worker_whose_lease_ended_changes_nothing() {
        let (store, row) = open(BOTH).await;
        let bella = recipe(&store, &row, BELLA).await;
        store.queue_speech(&row, &bella).await.unwrap();
        store.queue_speech(&row, &bella).await.unwrap();
        let first = store.claim_speech(false).await.unwrap().unwrap();
        assert!(store.claim_speech(false).await.unwrap().is_none());
        store.renew_speech(&first).await.unwrap();
        assert!(store.claim_speech(false).await.unwrap().is_none());
        sqlx::raw_sql("UPDATE speech_audio SET lease_until = 1")
            .execute(store.db().pool())
            .await
            .unwrap();
        let second = store.claim_speech(false).await.unwrap().unwrap();
        assert!(second.attempts > first.attempts);
        let root = store.manifest_root().await.unwrap();
        assert!(
            !store
                .finish_speech(&first, made(&store, "late").await)
                .await
                .unwrap()
        );
        // Its renewal does not extend the lease of the other worker.
        store.renew_speech(&first).await.unwrap();
        assert_eq!(store.manifest_root().await.unwrap(), root);
        assert!(
            store
                .finish_speech(&second, made(&store, "good").await)
                .await
                .unwrap()
        );
        assert_ne!(store.manifest_root().await.unwrap(), root);
        let assets = store.speech_assets(Some("b")).await.unwrap();
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].audio_hash.as_deref(), Some("good-audio"));
        // Another voice than the default one never replaces the chapter's audio.
        assert_eq!(canonical(&store, "22.md").await, (None, None));
        // A finished variant is not made again.
        store.queue_speech(&row, &bella).await.unwrap();
        assert!(store.claim_speech(false).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_result_whose_objects_were_collected_is_made_again() {
        let (store, row) = open(BOTH).await;
        let heart = recipe(&store, &row, HEART).await;
        store.queue_speech(&row, &heart).await.unwrap();
        let job = store.claim_speech(false).await.unwrap().unwrap();
        let root = store.manifest_root().await.unwrap();
        // The worker was suspended until its objects were due.
        let result = made(&store, "late").await;
        store.condemn_assets().await;
        assert!(store.finish_speech(&job, result.clone()).await.is_err());
        sqlx::raw_sql("DELETE FROM assets WHERE content_hash = 'late-marks'")
            .execute(store.db().pool())
            .await
            .unwrap();
        assert!(store.finish_speech(&job, result).await.is_err());
        assert_eq!(canonical(&store, "22.md").await, (None, None));
        assert_eq!(store.manifest_root().await.unwrap(), root);
        sqlx::raw_sql("UPDATE speech_audio SET lease_until = 1")
            .execute(store.db().pool())
            .await
            .unwrap();
        let again = store.claim_speech(false).await.unwrap().unwrap();
        let result = made(&store, "good").await;
        assert!(store.finish_speech(&again, result).await.unwrap());
        // A failure has no objects and is recorded.
        let bella = recipe(&store, &row, BELLA).await;
        store.queue_speech(&row, &bella).await.unwrap();
        let job = store.claim_speech(false).await.unwrap().unwrap();
        let failed = store.finish_speech(&job, Err("no voice".into())).await;
        assert!(failed.unwrap());
    }

    #[tokio::test]
    async fn variants_keep_their_objects_and_go_with_their_source() {
        let (store, mut row) = open(BOTH).await;
        let bella = recipe(&store, &row, BELLA).await;
        store.queue_speech(&row, &bella).await.unwrap();
        let job = store.claim_speech(false).await.unwrap().unwrap();
        let audio = store.put_blob(vec![1], "audio/x-caf").await.unwrap();
        let marks = store.put_blob(vec![2], "application/json").await.unwrap();
        let result = Ok((audio.clone(), marks));
        assert!(store.finish_speech(&job, result).await.unwrap());
        let collect = async || {
            store.age_assets().await;
            let lease = store.lease().await.unwrap();
            let grace = std::time::Duration::from_secs(60);
            store.collect_garbage(&lease, grace).await.unwrap();
            store.release(lease).await.unwrap();
            store.get_asset(&audio).await.unwrap().is_some()
        };
        assert!(collect().await);
        row.content_hash = "source-two".into();
        store.chapter(&row).await;
        assert!(store.speech_assets(None).await.unwrap().is_empty());
        assert!(!collect().await);
    }

    #[tokio::test]
    async fn a_result_for_an_edited_source_or_a_removed_voice_is_refused() {
        let (store, mut row) = open(BOTH).await;
        let bella = recipe(&store, &row, BELLA).await;
        store.queue_speech(&row, &bella).await.unwrap();
        let job = store.claim_speech(false).await.unwrap().unwrap();
        row.content_hash = "source-two".into();
        store.chapter(&row).await;
        assert!(
            !store
                .finish_speech(&job, made(&store, "old").await)
                .await
                .unwrap()
        );

        store.queue_speech(&row, &bella).await.unwrap();
        let job = store.claim_speech(false).await.unwrap().unwrap();
        store
            .configure("b", r#"{"voices":["kokoro:af_heart"]}"#)
            .await;
        assert!(store.queue_speech(&row, &bella).await.is_err());
        assert!(
            !store
                .finish_speech(&job, made(&store, "old").await)
                .await
                .unwrap()
        );
        assert!(store.speech_assets(None).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_setting_that_does_not_concern_a_job_does_not_stop_it() {
        let (store, row) = open(BOTH).await;
        let heart = recipe(&store, &row, HEART).await;
        store.queue_speech(&row, &heart).await.unwrap();
        let job = store.claim_speech(false).await.unwrap().unwrap();
        // The revision moves while the job runs; its recipe is still wanted.
        let other: SpeechConfig = serde_json::from_str(r#"{"bitrate_kbps":128}"#).unwrap();
        store
            .set_speech_scope(Some("b"), Some("text"), Some("en/23.md"), &other)
            .await
            .unwrap();
        assert!(
            store
                .finish_speech(&job, made(&store, "good").await)
                .await
                .unwrap()
        );
        // The default voice becomes the chapter's own audio.
        let baked = (Some("good-audio".into()), Some(heart.encode()));
        assert_eq!(canonical(&store, "22.md").await, baked);
    }

    #[tokio::test]
    async fn an_article_setting_removes_only_its_own_variants() {
        let (store, row) = open(BOTH).await;
        let sibling = chapter("b", "23.md", "source", "Sibling");
        store.chapter(&sibling).await;
        let heart = recipe(&store, &row, HEART).await;
        for chapter in [&row, &sibling] {
            store.queue_speech(chapter, &heart).await.unwrap();
            let job = store.claim_speech(false).await.unwrap().unwrap();
            assert!(
                store
                    .finish_speech(&job, made(&store, "good").await)
                    .await
                    .unwrap()
            );
        }
        let article: SpeechConfig = serde_json::from_str(r#"{"bitrate_kbps":128}"#).unwrap();
        let root = store.manifest_root().await.unwrap();
        let set = async |config: &SpeechConfig| {
            store
                .set_speech_scope(Some("b"), Some("text"), Some("en/22.md"), config)
                .await
                .unwrap();
        };
        set(&article).await;
        assert_ne!(store.manifest_root().await.unwrap(), root);
        let assets = store.speech_assets(None).await.unwrap();
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].rel_path, "23.md");
        // The same setting again changes nothing.
        let root = store.manifest_root().await.unwrap();
        set(&article).await;
        assert_eq!(store.manifest_root().await.unwrap(), root);
        // Audio made for the previous setting is not recorded.
        assert!(store.queue_speech(&row, &heart).await.is_err());
        store.registered(&["stale-audio", "stale-marks"]).await;
        let stale = crate::store::model::AudioBake {
            book_slug: "b",
            rendition: "text",
            lang: "en",
            rel_path: "22.md",
            content_hash: &row.content_hash,
            voice: &heart.encode(),
            audio_hash: "stale-audio",
            marks_hash: "stale-marks",
        };
        assert!(!store.set_chapter_audio(&stale).await.unwrap());
        let changed = recipe(&store, &row, HEART).await;
        assert_eq!(changed.bitrate_kbps, 128);
        store.queue_speech(&row, &changed).await.unwrap();
        let job = store.claim_speech(false).await.unwrap().unwrap();
        // A setting of the whole library reaches every variant.
        let faster: SpeechConfig = serde_json::from_str(r#"{"speed_percent":110}"#).unwrap();
        store
            .set_speech_scope(None, None, None, &faster)
            .await
            .unwrap();
        assert!(
            !store
                .finish_speech(&job, made(&store, "old").await)
                .await
                .unwrap()
        );
        assert!(store.speech_assets(None).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_encoding_setting_keeps_the_voice_of_the_rendition() {
        let store = Fixture::new().await;
        store.book_with_voice("b", Some("en-US-GuyNeural")).await;
        let row = chapter("b", "22.md", "source", "Hello");
        store.chapter(&row).await;
        store.configure("b", r#"{"bitrate_kbps":128}"#).await;
        let guy = recipe(&store, &row, "en-US-GuyNeural").await;
        store.queue_speech(&row, &guy).await.unwrap();
        let job = store.claim_speech(false).await.unwrap().unwrap();
        assert!(
            store
                .finish_speech(&job, made(&store, "good").await)
                .await
                .unwrap()
        );
        assert_eq!(canonical(&store, "22.md").await.1, Some(guy.encode()));
        // The same setting for the whole book wants the same recipe.
        let book: SpeechConfig = serde_json::from_str(r#"{"bitrate_kbps":128}"#).unwrap();
        store
            .set_speech_scope(Some("b"), None, None, &book)
            .await
            .unwrap();
        assert_eq!(store.speech_assets(None).await.unwrap().len(), 1);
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
    async fn automatic_narration_is_paused_deduplicated_and_not_retried_forever() {
        let (store, mut row) =
            open(r#"{"generation":"all","default_voice":"kokoro:af_heart"}"#).await;
        pass(&store).await;
        let count = async |name: &str| store.preparation_status(None).await.unwrap()[name].clone();
        assert_eq!(count("total").await, 1);
        assert!(store.claim_speech(true).await.unwrap().is_none());
        store.preparation_status(Some(true)).await.unwrap();
        assert!(store.claim_speech(false).await.unwrap().is_none());
        // A reader's request runs while automatic work is paused.
        let heart = recipe(&store, &row, HEART).await;
        store.queue_speech(&row, &heart).await.unwrap();
        let job = store.claim_speech(true).await.unwrap().unwrap();
        let failure = Err("test failure".to_owned());
        assert!(store.finish_speech(&job, failure).await.unwrap());
        store.preparation_status(Some(false)).await.unwrap();
        pass(&store).await;
        assert!(store.claim_speech(false).await.unwrap().is_none());
        assert_eq!(count("failed").await, 1);
        store.queue_speech(&row, &heart).await.unwrap();
        let job = store.claim_speech(false).await.unwrap().unwrap();
        assert!(
            store
                .finish_speech(&job, made(&store, "good").await)
                .await
                .unwrap()
        );
        pass(&store).await;
        assert_eq!(count("ready").await, 1);
        assert!(store.claim_speech(false).await.unwrap().is_none());
        // Turning it off stops work that is already queued.
        row.content_hash = "edited".into();
        store.chapter(&row).await;
        pass(&store).await;
        let off = r#"{"generation":"on_demand","default_voice":"kokoro:af_heart"}"#;
        store.configure("b", off).await;
        assert!(store.claim_speech(false).await.unwrap().is_none());
        assert!(store.speech_assets(None).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn automatic_narration_without_options_uses_the_default_queue() {
        let (store, mut row) = open(r#"{"generation":"all"}"#).await;
        pass(&store).await;
        assert!(store.claim_speech(false).await.unwrap().is_none());
        let task = store.claim_audio_task(false).await.unwrap().unwrap();
        assert!(!task.voice.starts_with("speech-v1:"));
        // A done task without its audio runs again; a failed one does not.
        assert!(store.finish_audio_task(&task).await.unwrap());
        pass(&store).await;
        let task = store.claim_audio_task(false).await.unwrap().unwrap();
        store.fail_audio_task(&task, "terminal", 1).await.unwrap();
        pass(&store).await;
        assert!(store.claim_audio_task(false).await.unwrap().is_none());
        row.content_hash = "edited".into();
        store.chapter(&row).await;
        pass(&store).await;
        store.configure("b", "{}").await;
        assert!(store.claim_audio_task(false).await.unwrap().is_none());
        assert!(store.all_audio_tasks().await.unwrap().is_empty());
    }
}
