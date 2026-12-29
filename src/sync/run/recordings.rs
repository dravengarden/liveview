//! Optional handoff of finished narration. The bundle is the timing object.
//! Sound and timings are registered before either reference becomes visible.
use super::*;
use crate::store::bodies::BUNDLE_MIME;

pub(super) struct Recording {
    pub audio: String,
    pub bundle: String,
}

pub(super) async fn import(
    store: &SqliteStore,
    dir: &Path,
    corpus: &mut Corpus,
) -> Result<(), String> {
    if !dir.is_dir() {
        return Err(format!("{}: expected a narration directory", dir.display()));
    }
    for ((book, rendition, lang), files) in &corpus.files {
        if rendition != "text" {
            continue;
        }
        for file in files {
            let path = leaf_path(book, rendition, lang, &file.rel);
            if corpus.documents.hash(&path).is_none() {
                continue;
            }
            let root = dir.join(book).join(rendition).join(lang);
            let bundle = root.join(format!("{}.json", file.rel));
            let track = root.join(format!("{}.mp3", file.rel));
            match read_pair(store, &bundle, &track, lang).await {
                Ok(Some(recording)) => {
                    corpus.recordings.insert(path, recording);
                }
                Ok(None) => {}
                Err(error) => corpus
                    .documents
                    .failures
                    .entry(book.clone())
                    .or_default()
                    .push(error),
            }
        }
    }
    Ok(())
}

async fn read_pair(
    store: &SqliteStore,
    bundle: &Path,
    track: &Path,
    lang: &str,
) -> Result<Option<Recording>, String> {
    if !bundle
        .try_exists()
        .map_err(|e| format!("{}: {e}", bundle.display()))?
        && !track
            .try_exists()
            .map_err(|e| format!("{}: {e}", track.display()))?
    {
        return Ok(None);
    }
    let bytes = read(bundle)?;
    let data: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", bundle.display()))?;
    if data["schema"] != 1
        || data["lang"] != lang
        || data["contract"] != 4
        || data["units"].as_array().is_none_or(Vec::is_empty)
        || !data["audio"]["durationMs"]
            .as_f64()
            .is_some_and(|n| n > 0.0)
    {
        return Err(format!(
            "{}: invalid narration bundle for {lang}",
            bundle.display()
        ));
    }
    let sound = read(track)?;
    if !sound.starts_with(b"ID3") && !matches!(sound.as_slice(), [0xff, b, ..] if b & 0xe0 == 0xe0)
    {
        return Err(format!("{}: expected an MP3 recording", track.display()));
    }
    let recording = Recording {
        audio: store.put_blob(sound, "audio/mpeg").await?,
        bundle: store.put_blob(bytes, BUNDLE_MIME).await?,
    };
    Ok(Some(recording))
}
