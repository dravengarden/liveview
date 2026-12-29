//! The JSON bodies that devices keep of a chapter, and the names a manifest
//! gives them. The routes answer with them and the packs carry them, byte for
//! byte the same.

use serde::Serialize;

use super::spoken::{Unit, spoken_sentences, spoken_units};
use crate::shared::{FileContent, FileType};

fn json(value: &impl Serialize) -> String {
    serde_json::to_string(value).expect("a chapter is JSON")
}

/// `/api/file`: the chapter as it is shown. `path` begins with the book, and
/// `lang` is the edition that the chapter is from.
pub fn file(path: &str, lang: &str, content: String) -> String {
    json(&FileContent {
        path: path.to_owned(),
        lang: lang.to_owned(),
        file_type: FileType::from_path(path),
        content,
    })
}

/// `/api/spoken`: the sentences of the narration. Their index is the
/// `data-sent` anchor that the player highlights and the index of the marks.
pub fn spoken(lang: &str, markdown: &str) -> String {
    #[derive(Serialize)]
    struct Spoken<'a> {
        lang: &'a str,
        sentences: Vec<String>,
    }
    json(&Spoken {
        lang,
        sentences: spoken_sentences(markdown),
    })
}

/// `/api/units`: prose sentences and classified other blocks (code, image, math,
/// table, HTML), each with the anchor of its block. The index of a unit matches
/// the marks and the `data-sent` anchor.
pub fn units(lang: &str, markdown: &str) -> String {
    #[derive(Serialize)]
    struct Units<'a> {
        lang: &'a str,
        units: Vec<Unit>,
    }
    json(&Units {
        lang,
        units: spoken_units(markdown),
    })
}

/// Manifest addresses of a text chapter's rendered body and read-along extras.
pub struct Names {
    pub text: String,
    pub spoken: String,
    pub units: String,
}

/// The `.spoken.md` file that `/api/spoken` answers with for a text chapter, by
/// its content hash.
#[derive(Clone, Copy)]
pub enum Script<'a> {
    Own(&'a str),
    /// The chapter's language has none, so that of the default language is read.
    Default(&'a str, &'a str),
}

/// The replica keeps a body for as long as its address is unchanged, so each
/// address folds in everything the served bytes derive from: the source hash,
/// the renderer version (a re-render of unchanged source must still reach
/// devices), and for the transcript the `.spoken.md` script it narrates. That is
/// the script of this language, or else that of the rendition's default language,
/// whose name is then part of the answer and of the address.
/// Version 1 keeps the source hash alone, the address every device already has.
pub fn names(content_hash: &str, render_version: i32, script: Option<Script<'_>>) -> Names {
    let base = if render_version <= 1 {
        content_hash.to_string()
    } else {
        format!("{content_hash}:r{render_version}")
    };
    let spoken = match script {
        Some(Script::Own(script)) => format!("{base}:spoken:{script}"),
        Some(Script::Default(lang, script)) => format!("{base}:spoken:{lang}:{script}"),
        None => format!("{base}:spoken"),
    };
    Names {
        units: format!("{base}:units"),
        spoken,
        text: base,
    }
}
