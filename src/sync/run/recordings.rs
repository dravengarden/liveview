//! An optional pair of document resources. Neither is a speech job result.
use super::*;
use crate::server::encoding::{AUDIO_VARIANT, remux_recording};
use crate::store::bodies::{BUNDLE_MIME, gunzip};

/// Optional media cannot veto the text publication. An explicit omission
/// or stale input removes the reference. An import error can reuse a
/// complete previous pair, subject to the same block checks.
pub(super) async fn import(store: &SqliteStore, dir: Option<&Path>, corpus: &mut Corpus) {
    let unavailable = dir.is_some_and(|d| !d.is_dir());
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
            let mut warning = None;
            let result = if let Some(blocks) = index.get("blocks") {
                let previous = || {
                    retain(
                        store,
                        corpus.documents.previous_recording(&path),
                        lang,
                        blocks,
                        index.contains_key("recording:sound"),
                    )
                };
                if let Some(root) = &root {
                    let incoming = if unavailable {
                        Err("narration directory unavailable".to_owned())
                    } else {
                        read_pair(store, root, &file.rel, lang, blocks).await
                    };
                    match incoming {
                        Ok(pair) => Ok(pair),
                        Err(error) => {
                            warning = Some(error);
                            previous().await
                        }
                    }
                } else {
                    previous().await
                }
            } else {
                Err("missing block index".into())
            };

            let index = corpus.documents.after.get_mut(&path).unwrap();
            index.retain(|name, _| !name.starts_with("recording:"));
            let outcome = match result {
                Ok(Import::Ready(pair)) => {
                    index.insert("recording:sound".into(), pair.sound);
                    index.insert(
                        format!("recording:bundle:{}", pair.duration_ms),
                        pair.bundle,
                    );
                    "kept previous recording"
                }
                Ok(Import::Stale) => {
                    warning.get_or_insert_with(|| "a block or its hash changed".into());
                    "recording omitted"
                }
                Ok(Import::Absent) => "recording omitted",
                Err(error) => {
                    warning = Some(match warning {
                        Some(first) => format!("{first}; {error}"),
                        None => error,
                    });
                    "recording omitted"
                }
            };
            if let Some(reason) = warning {
                tracing::warn!("{}: {outcome}: {reason}", chapter());
                corpus.check_warnings += 1;
            }
        }
    }
}

async fn retain(
    store: &SqliteStore,
    previous: Result<Option<Pair>, String>,
    lang: &str,
    blocks: &str,
    unchanged: bool,
) -> Result<Import, String> {
    let Some(pair) = previous? else {
        return Ok(Import::Absent);
    };
    for hash in [&pair.sound, &pair.bundle] {
        if store.files().size(hash).await?.unwrap_or_default() == 0 {
            return Err(format!("missing recording object {hash}"));
        }
    }
    // An unchanged document already validated the immutable
    // bundle. A newly rendered page needs a fresh comparison.
    if !unchanged {
        let data = store.files().get(&pair.bundle).await?;
        let bundle = decode(&data, lang)?;
        if !matches_blocks(store, blocks, &bundle).await? {
            return Ok(Import::Stale);
        }
    }
    Ok(Import::Ready(pair))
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
