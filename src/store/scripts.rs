//! Narration scripts: what a voice says for a chapter, one text for each clip.
//!
//! A script is a file in `scripts/`, named by the hash of its bytes, and that
//! name is the identity of the narration work. An edit that changes no spoken
//! word keeps it, and an edited narration of a table changes it. Whoever makes
//! audio reads only the script, never the chapter.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::bodies::Packed;
use super::content::BlobStore;
use super::db::statement;
use super::files::FileStore;
use super::sqlite::SqliteStore;
use crate::config::RenditionKind;
use crate::content::narration::NarrationStore;
use crate::content::{speakable, spoken};

#[derive(Serialize, Deserialize)]
struct Script {
    v: u32,
    texts: Vec<String>,
}

/// The texts of a chapter, one clip each. An audiobook speaks its curated
/// `.spoken.md` script sentence by sentence. Text read-aloud speaks one clip per
/// UNIT of the displayed markdown, so the mark index equals the `/api/units`
/// index the in-place highlight anchors on; the speech registry decides each
/// unit's spoken text (prose normalized for the ear; tables, diagrams, math and
/// code resolved from pre-generated narration; anything unhandled is a silent
/// step-over). No model call is made here. The settings of a voice, such as its
/// pronunciations, are applied later.
pub fn speech_texts(
    kind: RenditionKind,
    markdown: &str,
    lang: &str,
    narration: &NarrationStore,
) -> Vec<String> {
    match kind {
        RenditionKind::Audio => spoken::spoken_sentences(markdown),
        RenditionKind::Text => spoken::spoken_units(markdown)
            .iter()
            .map(|unit| speakable::unit_speech(unit, lang, narration))
            .collect(),
    }
}

/// The script file of a chapter, or `None` when nothing in it is spoken.
pub fn pack(
    kind: RenditionKind,
    markdown: &str,
    lang: &str,
    narration: &NarrationStore,
) -> Option<Packed> {
    let texts = speech_texts(kind, markdown, lang, narration);
    if texts.iter().all(|text| text.trim().is_empty()) {
        return None;
    }
    let bytes = serde_json::to_vec(&Script { v: 1, texts }).expect("texts are JSON");
    Some(Packed {
        hash: blake3::hash(&bytes).to_hex().to_string(),
        bytes,
    })
}

pub fn unpack(bytes: &[u8]) -> Result<Vec<String>, String> {
    let script: Script =
        serde_json::from_slice(bytes).map_err(|error| format!("decode script: {error}"))?;
    match script.v {
        1 => Ok(script.texts),
        other => Err(format!("script version {other} is not known")),
    }
}

/// Store a script and return its name.
pub async fn write(scripts: &FileStore, script: Packed) -> Result<String, String> {
    scripts
        .put_if_absent(&script.hash, script.bytes, "")
        .await?;
    Ok(script.hash)
}

impl SqliteStore {
    pub fn scripts(&self) -> &FileStore {
        &self.scripts
    }

    /// Delete the scripts that no chapter has. Only the holder of the publish
    /// lease may do this, because a publisher writes its scripts before the rows
    /// that name them.
    pub async fn sweep_scripts(&self) -> Result<usize, String> {
        let used: Vec<(String,)> = self.db.rows(statement("script_hashes")).await?;
        let used: HashSet<String> = used.into_iter().map(|(hash,)| hash).collect();
        let mut deleted = 0;
        for name in self.scripts.keys().map_err(|error| error.to_string())? {
            if !used.contains(&name) {
                self.scripts.delete(&name).await?;
                deleted += 1;
            }
        }
        self.scripts.sweep().map_err(|error| error.to_string())?;
        Ok(deleted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MD: &str =
        "# Title\n\nFirst sentence. Second sentence.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";

    fn hash(kind: RenditionKind, markdown: &str) -> Option<String> {
        pack(kind, markdown, "en", &NarrationStore::empty()).map(|script| script.hash)
    }

    #[test]
    fn a_script_has_a_text_for_each_sentence_or_unit() {
        let none = NarrationStore::empty();
        let texts = |kind| speech_texts(kind, MD, "en", &none);
        assert_eq!(texts(RenditionKind::Audio), spoken::spoken_sentences(MD));
        assert_eq!(
            texts(RenditionKind::Text).len(),
            spoken::spoken_units(MD).len()
        );
        let packed = pack(RenditionKind::Text, MD, "en", &none).unwrap();
        assert_eq!(unpack(&packed.bytes).unwrap(), texts(RenditionKind::Text));
        assert!(unpack(br#"{"v":2,"texts":[]}"#).is_err());
    }

    #[test]
    fn a_script_is_named_by_what_is_said() {
        let text = RenditionKind::Text;
        assert_eq!(hash(text, "Two words"), hash(text, "Two  *words*\n"));
        assert_ne!(hash(text, "Two words"), hash(text, "Three words"));
        for silent in ["", "---\n", "```\n\n```\n"] {
            assert_eq!(hash(text, silent), None, "{silent:?}");
        }
        // The narration of a table is part of what is said.
        let units = spoken::spoken_units(MD);
        let key = speakable::narration_keys(&units, "en").remove(0);
        let narrated = NarrationStore::from_pairs([(key, "Two columns.".to_owned())]);
        assert_ne!(
            pack(text, MD, "en", &narrated).unwrap().hash,
            hash(text, MD).unwrap()
        );
    }
}
