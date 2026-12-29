//! An optional pair of document resources. Neither is a speech job result.
use super::*;
use crate::server::encoding::{AUDIO_VARIANT, remux_recording};
use crate::store::bodies::{BUNDLE_MIME, gunzip};

pub(super) async fn import(
    store: &SqliteStore,
    dir: Option<&Path>,
    corpus: &mut Corpus,
) -> Result<(), String> {
    if let Some(dir) = dir
        && !dir.is_dir()
    {
        return Err(format!("{}: expected a narration directory", dir.display()));
    }
    for ((book, rendition, lang), files) in &corpus.files {
        if rendition != "text" {
            continue;
        }
        let root = dir.map(|d| d.join(book).join(rendition).join(lang));
        for file in files {
            let path = leaf_path(book, rendition, lang, &file.rel);
            let Some(index) = corpus.documents.after.get(&path) else {
                continue;
            };
            let chapter = || format!("{book}/{rendition}/{lang}/{}", file.rel);
            let current = index
                .get("blocks")
                .ok_or_else(|| format!("{}: missing block index", chapter()))?;
            let pair = if let Some(root) = &root {
                read_pair(store, root, &file.rel, lang, current).await
            } else {
                // A normal publish keeps the recording. A new block index
                // requires checking even if no new recording was supplied.
                if index.contains_key("recording:sound") {
                    continue;
                }
                let Some(pair) = corpus.documents.previous_recording(&path) else {
                    continue;
                };
                let data = store.files().get(&pair.bundle).await?;
                let bundle = decode(&data, lang).map_err(|e| format!("{}: {e}", chapter()))?;
                Ok(if matches_blocks(store, current, &bundle).await? {
                    Import::Ready(pair)
                } else {
                    Import::Stale
                })
            };
            let index = corpus.documents.after.get_mut(&path).unwrap();
            index.retain(|name, _| !name.starts_with("recording:"));
            match pair {
                Ok(Import::Ready(pair)) => {
                    index.insert("recording:sound".into(), pair.sound);
                    index.insert(
                        format!("recording:bundle:{}", pair.duration_ms),
                        pair.bundle,
                    );
                }
                Ok(Import::Stale) => {
                    tracing::warn!(
                        "{}: recording omitted because a block or its hash changed",
                        chapter()
                    );
                    corpus.check_warnings += 1;
                }
                Ok(Import::Absent) => {}
                Err(error) => corpus
                    .documents
                    .failures
                    .entry(book.clone())
                    .or_default()
                    .push(format!("{}: {error}", chapter())),
            }
        }
    }
    Ok(())
}

pub(super) struct Pair {
    pub sound: String,
    pub bundle: String,
    pub duration_ms: u64,
}

enum Import {
    Ready(Pair),
    Absent,
    Stale,
}

fn decode(data: &[u8], lang: &str) -> Result<serde_json::Value, String> {
    let bundle: serde_json::Value = serde_json::from_slice(data).map_err(|e| e.to_string())?;
    if bundle["schema"] != 1
        || bundle["lang"] != lang
        || bundle["units"].as_array().is_none_or(Vec::is_empty)
        || bundle["audio"]["durationMs"].as_u64().unwrap_or_default() == 0
    {
        return Err(format!("invalid narration bundle for {lang}"));
    }
    Ok(bundle)
}

async fn matches_blocks(
    store: &SqliteStore,
    hash: &str,
    bundle: &serde_json::Value,
) -> Result<bool, String> {
    #[derive(serde::Deserialize)]
    struct Block {
        id: String,
        hash: String,
    }
    #[derive(serde::Deserialize)]
    struct Index {
        contract: u64,
        blocks: Vec<Block>,
    }
    let data = store.files().get(hash).await?;
    let index: Index = serde_json::from_slice(&gunzip(&data)?).map_err(|e| e.to_string())?;
    let blocks: HashMap<_, _> = index.blocks.into_iter().map(|b| (b.id, b.hash)).collect();
    Ok(bundle["contract"] == index.contract
        && bundle["units"].as_array().unwrap().iter().all(|unit| {
            unit["block"]
                .as_str()
                .and_then(|id| blocks.get(id))
                .is_some_and(|hash| unit["blockHash"] == *hash)
        }))
}

async fn read_pair(
    store: &SqliteStore,
    root: &Path,
    rel: &str,
    lang: &str,
    blocks: &str,
) -> Result<Import, String> {
    let bundle = root.join(format!("{rel}.json"));
    let track = root.join(format!("{rel}.mp3"));
    if !bundle.try_exists().map_err(|e| e.to_string())?
        && !track.try_exists().map_err(|e| e.to_string())?
    {
        return Ok(Import::Absent);
    }
    let bytes = read(&bundle)?;
    let data = decode(&bytes, lang).map_err(|e| format!("{}: {e}", bundle.display()))?;
    if !matches_blocks(store, blocks, &data).await? {
        return Ok(Import::Stale);
    }
    let sound = remux_recording(read(&track)?)
        .await
        .map_err(|e| format!("{}: {e}", track.display()))?;
    Ok(Import::Ready(Pair {
        sound: store.put_blob(sound, AUDIO_VARIANT.mime).await?,
        bundle: store.put_blob(bytes, BUNDLE_MIME).await?,
        duration_ms: data["audio"]["durationMs"].as_u64().unwrap(),
    }))
}
