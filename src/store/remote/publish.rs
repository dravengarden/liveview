use super::*;
use crate::store::{
    bodies,
    content::{BlobStore, ContentStore},
    db::lists,
    files::FileStore,
};
use std::collections::{BTreeMap, BTreeSet};

pub(super) async fn once(r: &Remote, s: &SqliteStore) -> Result<(), String> {
    let token = r.post("publish", json!({"op":"lease"})).await?;
    let token = token["token"].as_str().ok_or("missing publish lease")?;
    let work = apply(r, s, token);
    tokio::pin!(work);
    let result = loop {
        tokio::select! {
            v=&mut work=>break v,
            _=sleep(Duration::from_secs(30))=>{
                if let Err(e)=r.post("publish",json!({"op":"renew","token":token})).await{break Err(e)}
            }
        }
    };
    if r.retry.load(Ordering::Relaxed) == 0 {
        let _ = r
            .post("publish", json!({"op":"release","token":token}))
            .await;
    }
    result?;
    if !r
        .post("speech", json!({"op":"online"}))
        .await?
        .as_bool()
        .ok_or("invalid LiveHub status")?
    {
        speech::missing(r, s, false).await?;
    }
    Ok(())
}

fn fields(row: &Value, names: &str) -> Vec<Value> {
    names.split_whitespace().map(|k| row[k].clone()).collect()
}
fn step(steps: &mut Vec<Value>, name: &str, rows: Vec<Value>) {
    for chunk in lists(rows) {
        steps.push(if name == "publish_books" {
            json!([name, chunk, now_millis()])
        } else {
            json!([name, chunk])
        });
    }
}

async fn without_marks(
    store: &SqliteStore,
    objects: &FileStore,
    hash: &str,
) -> Result<String, String> {
    let bytes = bodies::gunzip(&store.files().get(hash).await?)?;
    let mut clean = vec![];
    for line in bytes.split_inclusive(|b| *b == b'\n') {
        if line == b"\n" || serde_json::from_slice::<Value>(line).map_err(error)?["kind"] != "marks"
        {
            clean.extend_from_slice(line)
        }
    }
    if clean == bytes {
        return Ok(hash.into());
    }
    let data = bodies::gzip(&clean)?;
    let key = bodies::hash_of(bodies::PACK_MIME, &data)?;
    objects.put_if_absent(&key, data, bodies::PACK_MIME).await?;
    Ok(key)
}

const BOOK: &str = "slug label description tags collection author cover_hash backdrop_hash card_backdrop_hash default_rendition subtree_hash pack_hash created_at updated_at";
const CHAPTER: &str = "book_slug rendition lang rel_path file_type content_hash render_version body_hash html_bytes asset_hash speech_hash";

async fn apply(r: &Remote, s: &SqliteStore, token: &str) -> Result<(), String> {
    let before = s.state().await?.deployment();
    let root = before.0.as_deref().ok_or("local store is unpublished")?;
    let state = r
        .table("server_state")
        .await?
        .pop()
        .ok_or("missing state")?;
    let local = backup::rows(s.db(), "server_state")
        .await?
        .pop()
        .ok_or("missing local state")?;
    let objects = FileStore::open(&s.db().dir().join("remote-objects"))?;
    let mut refs = BTreeSet::new();
    let mut steps = vec![];
    let mut off = BTreeSet::new();
    let mut enabled = BTreeSet::new();
    let mut requires_audio = BTreeMap::new();
    let mut changed = BTreeSet::new();
    let mut docs = vec![];
    let mut scripts = vec![];
    for (name, columns, n) in [
        ("books", BOOK, 1),
        (
            "renditions",
            "book_slug kind label default_lang voice manifest ord",
            2,
        ),
        ("editions", "book_slug rendition lang label ord", 3),
        ("chapters", CHAPTER, 4),
    ] {
        let key = |v: &Value| json!(&fields(v, columns)[..n]).to_string();
        let mut old: BTreeMap<_, _> = r
            .table(name)
            .await?
            .into_iter()
            .map(|v| (key(&v), v))
            .collect();
        let mut writes = vec![];
        for mut row in backup::rows(s.db(), name).await? {
            let prev = old.remove(&key(&row)).unwrap_or(Value::Null);
            match name {
                "books" => {
                    let on = if prev.is_null() {
                        row["audio_on"] == 1
                    } else {
                        prev["audio_on"] == 1
                    };
                    if on && !prev.is_null() {
                        let slug = row["slug"].as_str().ok_or("missing slug")?.to_owned();
                        if let Some(pack) = row["pack_hash"].as_str() {
                            requires_audio.insert(pack.to_owned(), slug.clone());
                        }
                        enabled.insert(slug);
                    }
                    if !on {
                        off.insert(row["slug"].as_str().ok_or("missing slug")?.to_owned());
                        if let Some(pack) = row["pack_hash"].as_str() {
                            row["pack_hash"] = without_marks(s, &objects, pack).await?.into();
                        }
                    }
                    if fields(&prev, BOOK) == fields(&row, BOOK) {
                        continue;
                    }
                    refs.extend(
                        fields(
                            &row,
                            "cover_hash backdrop_hash card_backdrop_hash pack_hash",
                        )
                        .into_iter()
                        .filter_map(|v| v.as_str().map(str::to_owned)),
                    );
                    let tags = serde_json::from_str(row["tags"].as_str().ok_or("missing tags")?)
                        .map_err(error)?;
                    row["tags"] = tags;
                    row.as_object_mut()
                        .unwrap()
                        .retain(|k, _| BOOK.split_whitespace().any(|f| f == k) || k == "audio_on");
                    writes.push(row);
                }
                "chapters" => {
                    let mut resources: Value =
                        serde_json::from_str(row["resources"].as_str().ok_or("missing resources")?)
                            .map_err(error)?;
                    if off.contains(row["book_slug"].as_str().ok_or("missing slug")?)
                        && let Some(map) = resources.as_object_mut()
                    {
                        map.retain(|name, _| !name.starts_with("recording:"));
                    }
                    let previous: Value =
                        serde_json::from_str(prev["resources"].as_str().unwrap_or("[]"))
                            .map_err(error)?;
                    let values = fields(&row, CHAPTER);
                    let old_values = fields(&prev, CHAPTER);
                    let mut id = fields(&row, "book_slug rendition lang rel_path");
                    let replaced = values[..10] != old_values[..10];
                    if replaced {
                        refs.extend(
                            fields(&row, "body_hash asset_hash")
                                .into_iter()
                                .filter_map(|v| v.as_str().map(str::to_owned)),
                        );
                        let short: serde_json::Map<_, _> = "brlptcvynas"
                            .chars()
                            .map(|k| k.to_string())
                            .zip(values)
                            .collect();
                        writes.push(Value::Object(short));
                    } else if row["speech_hash"] != prev["speech_hash"] {
                        id.push(row["speech_hash"].clone());
                        scripts.push(json!(id));
                        id.pop();
                    }
                    if replaced || row["speech_hash"] != prev["speech_hash"] {
                        changed.insert(row["book_slug"].as_str().ok_or("missing book")?.to_owned());
                    }
                    if (replaced && resources.is_object()) || previous != resources {
                        let map = resources.as_object().cloned().unwrap_or_default();
                        let slug = row["book_slug"].as_str().ok_or("missing slug")?;
                        if enabled.contains(slug) {
                            for (name, v) in &map {
                                if name.starts_with("recording:")
                                    && let Some(hash) = v.as_str()
                                {
                                    requires_audio.insert(hash.to_owned(), slug.to_owned());
                                }
                            }
                        }
                        refs.extend(map.values().filter_map(|v| v.as_str().map(str::to_owned)));
                        docs.push(json!([id, map]));
                    }
                }
                _ => {
                    if fields(&row, columns) != fields(&prev, columns) {
                        writes.push(json!(fields(&row, columns)))
                    }
                }
            }
        }
        let drops = old
            .values()
            .map(|v| {
                if n == 1 {
                    v["slug"].clone()
                } else {
                    json!(&fields(v, columns)[..n])
                }
            })
            .collect();
        step(&mut steps, &format!("publish_drop_{name}"), drops);
        step(&mut steps, &format!("publish_{name}"), writes);
    }
    step(&mut steps, "publish_documents", docs);
    step(&mut steps, "publish_scripts", scripts);
    step(
        &mut steps,
        "publish_drop_stale_jobs",
        changed.into_iter().map(Value::String).collect(),
    );
    let trees = "tree_text_hash tree_audio_hash";
    if steps.is_empty()
        && state["root_hash"] == root
        && fields(&state, trees) == fields(&local, trees)
    {
        return Ok(());
    }
    steps.push(json!(["publish_drop_policies"]));
    refs.extend(
        fields(&local, trees)
            .into_iter()
            .filter_map(|v| v.as_str().map(str::to_owned)),
    );
    let live: BTreeSet<_> = r
        .table("assets")
        .await?
        .into_iter()
        .filter(|a| a["condemned_at"].is_null())
        .filter_map(|a| a["content_hash"].as_str().map(str::to_owned))
        .collect();
    for hash in refs.difference(&live) {
        let (mime, data) = if let Some(asset) = s.get_asset(hash).await? {
            (asset.mime, s.files().get(hash).await?)
        } else {
            (bodies::PACK_MIME.into(), objects.get(hash).await?)
        };
        if let Some(book) = requires_audio.get(hash)
            && !r.enabled(book).await?
        {
            return Err("remote audio switch changed".into());
        }
        r.put(hash, &mime, data).await?;
    }
    if before != s.state().await?.deployment() {
        return Err("local deployment changed".into());
    }
    step(
        &mut steps,
        "publish_fence_more",
        refs.into_iter().map(Value::String).collect(),
    );
    r.post(
        "publish",
        json!({
            "op":"commit","token":token,"expected":state["root_hash"],
            "revision":state["policy_revision"],"root":root,
            "text":local["tree_text_hash"],"audio":local["tree_audio_hash"],
            "policies_changed":false,"hashes":[],"steps":steps
        }),
    )
    .await?;
    Ok(())
}
