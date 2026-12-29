//! Narration settings.
//!
//! Settings have one revision. Whatever was decided from them proves in its
//! batch that the revision is still the same, and decides again when it is not.
//! The work itself is in [`super::jobs`].

use std::collections::HashMap;

use serde::Serialize;
use serde_json::json;
use sqlx::FromRow;

use super::db::{Statement, lists, statement};
use super::jobs::{Voices, enqueue_rows};
use super::sqlite::SqliteStore;
use crate::speech::{Recipe, SpeechConfig, SpeechOverride, SpeechPolicy};

/// A voice of a chapter that is not its default one.
#[derive(Clone, Debug, FromRow, Serialize)]
pub struct SpeechAsset {
    pub book_slug: String,
    pub rendition: String,
    pub lang: String,
    pub rel_path: String,
    pub profile: String,
    pub status: String,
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
    pub marks_mime: Option<String>,
    pub audio_voice: Option<String>,
    pub audio_hash: Option<String>,
    pub marks_hash: Option<String>,
    pub audio_size: Option<i64>,
    /// The state of the work on the default voice, while there is some.
    pub job_status: Option<String>,
    /// Nothing in it is spoken, so it never gets audio.
    pub silent: bool,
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

/// The voice of a server that sets one for books that name none.
pub fn server_voice() -> Option<String> {
    let voice = std::env::var("LIVEVIEW_TTS_VOICE").ok();
    voice.filter(|voice| !voice.is_empty())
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
        voices: &Voices,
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
    /// of a rendition. The variants they no longer offer go, and the chapters
    /// whose default voice they change are queued to be made again.
    pub(super) async fn write_speech_scope(
        &self,
        book: Option<&str>,
        rendition: Option<&str>,
        chapter: Option<&str>,
        config: &SpeechConfig,
    ) -> Result<(), String> {
        config.validate()?;
        // The audio switch of a book decides what is made; see `jobs`.
        let config = &config.without_generation();
        if (rendition.is_some() && book.is_none()) || (chapter.is_some() && rendition.is_none()) {
            return Err("Invalid speech scope".into());
        }
        let scope = (book.unwrap_or_default(), rendition.unwrap_or_default());
        loop {
            let revision = self.state().await?.policy_revision;
            let before = self.policies().await?;
            let mut policies = before.clone();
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
            let voices = self.voices().await?;
            let revoiced = self
                .revoice((book, rendition), (&before, &voices), (&policies, &voices))
                .await?;
            batch.extend(enqueue_rows(revoiced, revision, false));
            batch.push(statement("policy_move").bind(revision));
            if self.db.batch(batch).await?.last() == Some(&1) {
                return self.prune_variants(book, rendition).await;
            }
        }
    }
}
