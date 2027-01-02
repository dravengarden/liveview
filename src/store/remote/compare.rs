use super::*;
use crate::store::bodies::gunzip;
use std::collections::{BTreeMap, BTreeSet};

type Entries = BTreeMap<String, Value>;

/// Entries per UTC day and checkpoint. With two object reads each, this stays
/// below a fifth of the Worker's own daily limits and passes a library of 40,000
/// entries in nine days.
const DAILY: usize = 4500;

fn entries(dag: &Value, off: &BTreeSet<String>) -> Result<Entries, String> {
    let mut all = Entries::new();
    for item in dag["resources"].as_array().ok_or("missing DAG resources")? {
        let path = item["path"].as_str().ok_or("missing path")?;
        let kind = item["kind"].as_str().ok_or("missing kind")?;
        let disabled = off.contains(path.split('/').next().unwrap_or_default());
        if disabled && matches!(kind, "audio" | "marks") {
            continue;
        }
        let mut add = |part: &str, v: &Value| {
            if v.is_null() {
                return;
            }
            let mut id = json!([path, kind, part]).to_string();
            while all.contains_key(&id) {
                id.push('+')
            }
            all.insert(id, json!({"hash":v["hash"],"url":v["url"]}));
        };
        add("", item);
        add("legacy", &item["legacy"]);
        add("blocks", &item["blocks"]);
        if !disabled {
            for k in ["sound", "bundle"] {
                add(k, &item["recording"][k])
            }
        }
        if let Some(resources) = item["resources"].as_array() {
            for v in resources {
                add(&format!("resource:{}", v["name"]), v)
            }
        }
    }
    Ok(all)
}

async fn fetch(
    r: &Remote,
    base: &str,
    auth: Option<&HeaderValue>,
    url: &str,
) -> Result<(u16, Vec<u8>), String> {
    if !url.starts_with("/api/") {
        return Err("unexpected resource URL".into());
    }
    let mut req = r.client.get(format!("{base}{url}"));
    if let Some(h) = auth {
        req = req.header(AUTHORIZATION, h.clone())
    }
    let response = req
        .send()
        .await
        .map_err(|_| "comparison connection failed")?;
    let status = response.status().as_u16();
    if matches!(status, 429 | 503) && response.headers().contains_key("retry-after") {
        let after = response.headers()["retry-after"]
            .to_str()
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(60);
        r.retry.store(after.min(86400), Ordering::Relaxed);
        return Err(format!("HTTP {status}, Retry-After {after}"));
    }
    let gzip = response
        .headers()
        .get("content-encoding")
        .is_some_and(|h| h == "gzip");
    let bytes = response.bytes().await.map_err(error)?;
    Ok((
        status,
        if gzip {
            gunzip(&bytes)?
        } else {
            bytes.to_vec()
        },
    ))
}

async fn dag(r: &Remote, base: &str, auth: Option<&HeaderValue>) -> Result<Value, String> {
    let (code, data) = fetch(r, base, auth, "/api/dag?body=2").await?;
    if code != 200 {
        return Err(format!("DAG HTTP {code}"));
    }
    serde_json::from_slice(&data).map_err(error)
}

fn strip_audio(v: &mut Value) {
    match v {
        Value::Array(a) => a.iter_mut().for_each(strip_audio),
        Value::Object(o) => {
            o.remove("audio");
            if o.contains_key("id") && o.contains_key("voices") {
                o.remove("status");
                for voice in o
                    .get_mut("voices")
                    .and_then(Value::as_array_mut)
                    .into_iter()
                    .flatten()
                {
                    if let Some(fields) = voice.as_object_mut() {
                        fields.retain(|k, _| {
                            !matches!(
                                k.as_str(),
                                "audio_hash" | "marks_hash" | "seconds" | "bytes" | "status"
                            )
                        });
                    }
                }
            }
            o.values_mut().for_each(strip_audio);
        }
        _ => {}
    }
}

/// Rust writes a whole number of seconds as `379.0`, JavaScript as `379`.
fn plain_numbers(v: &mut Value) {
    match v {
        Value::Array(a) => a.iter_mut().for_each(plain_numbers),
        Value::Object(o) => o.values_mut().for_each(plain_numbers),
        Value::Number(n) if n.is_f64() => {
            if let Some(f) = n.as_f64()
                && f.fract() == 0.0
                && f.abs() < 9e15
            {
                *v = json!(f as i64);
            }
        }
        _ => {}
    }
}

/// Recordings that only the remote server has. The speech consumer makes them for
/// its own switches and readers, so they say nothing about the copied content.
fn made_remotely(left: &Entries, right: &Entries) -> Vec<String> {
    right
        .keys()
        .filter(|id| !left.contains_key(*id))
        .filter(|id| {
            let fields: Vec<String> =
                serde_json::from_str(id.trim_end_matches('+')).unwrap_or_default();
            matches!(
                fields.iter().map(String::as_str).collect::<Vec<_>>()[..],
                [_, "audio" | "marks", _] | [_, _, "sound" | "bundle"]
            )
        })
        .cloned()
        .collect()
}

fn digest(bytes: &[u8], disabled: bool) -> String {
    // JSON member order, whitespace and number style are not part of a
    // response's meaning.
    let canonical = serde_json::from_slice::<Value>(bytes).ok().map(|mut v| {
        if disabled {
            strip_audio(&mut v);
        }
        plain_numbers(&mut v);
        v.to_string()
    });
    blake3::hash(canonical.as_ref().map_or(bytes, |s| s.as_bytes())).to_string()
}

pub(super) async fn run(
    r: &Remote,
    home: &str,
    file: Option<&Path>,
    limit: usize,
    path: &Path,
) -> Result<(), String> {
    // Two timers must not spend the same reservation.
    let mut lock_path = path.as_os_str().to_owned();
    lock_path.push(".lock");
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(lock_path)
        .map_err(error)?;
    lock.try_lock().map_err(error)?;
    let mut state: Value = if path.exists() {
        serde_json::from_slice(&std::fs::read(path).map_err(error)?).map_err(error)?
    } else {
        json!({"comparison":1})
    };
    if state["comparison"] != 1 {
        return Err("invalid checkpoint".into());
    }
    let now = now_millis() / 1000;
    if state["retry_at"].as_i64().unwrap_or(0) > now {
        return Err("waiting for Retry-After".into());
    }
    let day = now / 86400;
    let used = if state["day"] == day {
        state["reserved"].as_u64().unwrap_or(0) as usize
    } else {
        0
    };
    // Reserve before making calls, even if the process is interrupted. Two R2
    // reads per URL cover both a blob and an overlay. Amortize DAG generation.
    let count = limit.min(DAILY.saturating_sub(used.saturating_add(10)));
    if count == 0 {
        return Err("slice exhausted; resume next UTC day".into());
    }
    state["day"] = json!(day);
    state["reserved"] = json!(used + count + 10);
    save(path, &state)?;
    let session = file.map(bearer).transpose()?;
    let result = slice(r, home, session.as_ref(), count, &mut state).await;
    let retry = r.retry.load(Ordering::Relaxed);
    if retry > 0 {
        state["retry_at"] = json!(now_millis() / 1000 + retry as i64);
    }
    save(path, &state)?;
    result?;
    eprintln!(
        "{} of {} entries, {} differences, {} recordings made remotely",
        state["next"],
        state["total"],
        state["differences"].as_array().unwrap().len(),
        state["made_remotely"]
    );
    state.as_object_mut().unwrap().remove("checked");
    println!("{state}");
    Ok(())
}

async fn slice(
    r: &Remote,
    home: &str,
    auth: Option<&HeaderValue>,
    limit: usize,
    state: &mut Value,
) -> Result<(), String> {
    let a = dag(r, home, auth).await?;
    let b = dag(r, &r.base, Some(&r.auth)).await?;
    let books = r.table("books").await?;
    let off: BTreeSet<String> = books
        .iter()
        .filter(|v| v["audio_on"] == 0)
        .filter_map(|v| v["slug"].as_str().map(str::to_owned))
        .collect();
    let left = entries(&a, &off)?;
    let mut right = entries(&b, &off)?;
    let made = made_remotely(&left, &right);
    // The lists of these books name the new recordings. Compare the rest of them.
    let mut partial = off;
    for id in &made {
        right.remove(id);
        let fields: Vec<String> = serde_json::from_str(id.trim_end_matches('+')).map_err(error)?;
        partial.extend(fields[0].split('/').next().map(str::to_owned));
    }
    let keys = left.keys().chain(right.keys()).collect::<BTreeSet<_>>();
    // Keep work for immutable entries even if new speech changed the epoch
    // between slices. A changed address always needs a fresh comparison.
    let identity = json!([home, r.base]);
    if state["origins"] != identity {
        state["origins"] = identity;
        state["checked"] = json!({});
        state["differences"] = json!([]);
    }
    state["roots"] = json!([a["root"], b["root"]]);
    state["total"] = json!(keys.len());
    state["made_remotely"] = json!(made.len());
    let mut pending = Vec::new();
    let mut current = BTreeSet::new();
    for key in keys {
        let stamp = blake3::hash(
            json!([key, left.get(key), right.get(key)])
                .to_string()
                .as_bytes(),
        )
        .to_string();
        if state["checked"][key] != stamp {
            pending.push((key, stamp));
        } else {
            current.insert(key.as_str());
        }
    }
    state["checked"]
        .as_object_mut()
        .ok_or("invalid checkpoint")?
        .retain(|k, _| current.contains(k.as_str()));
    state["differences"]
        .as_array_mut()
        .ok_or("invalid checkpoint")?
        .retain(|d| d["entry"].as_str().is_some_and(|k| current.contains(k)));
    state["next"] = json!(current.len());
    state["complete"] = json!(false);
    for (i, (key, stamp)) in pending.into_iter().take(limit).enumerate() {
        let l = left.get(key);
        let h = right.get(key);
        let diff = match (l, h) {
            (Some(x), Some(y)) => {
                let url = |v: &Value| v["url"].as_str().map(str::to_owned).ok_or("missing URL");
                let (sa, ba) = fetch(r, home, auth, &url(x)?).await?;
                let (sb, bb) = fetch(r, &r.base, Some(&r.auth), &url(y)?).await?;
                // Speech and contents list hashes include the omitted
                // recordings. Compare their remaining fields instead.
                let disabled = url(x)?
                    .split('?')
                    .next()
                    .and_then(|p| {
                        p.strip_prefix("/api/speech/")
                            .or_else(|| p.strip_prefix("/api/contents/"))
                    })
                    .is_some_and(|slug| partial.contains(slug));
                let da = digest(&ba, disabled);
                let db = digest(&bb, disabled);
                (x["url"] != y["url"]
                    || !disabled && x["hash"] != y["hash"]
                    || sa != sb
                    || da != db)
                    .then(
                        || json!({"entry":key,"home":x,"remote":y,"status":[sa,sb],"body":[da,db]}),
                    )
            }
            _ => Some(json!({"entry":key,"home":l,"remote":h})),
        };
        if let Some(d) = diff {
            state["differences"]
                .as_array_mut()
                .ok_or("invalid checkpoint")?
                .push(d);
        }
        state["checked"][key] = stamp.into();
        state["next"] = json!(current.len() + i + 1);
    }
    state["complete"] = json!(state["next"] == state["total"]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn track_nested_entries_and_skip_only_disabled_recordings() {
        let dag = json!({"resources":[
            {"kind":"text","path":"tide/text/en/a","hash":"page","legacy":{"hash":"old"},
            "resources":[{"name":"pic","hash":"image"}],"blocks":{"hash":"units"},
            "recording":{"sound":{"hash":"sound"},"bundle":{"hash":"bundle"}}},
            {"kind":"audio","path":"tide/text/en/a#audio","hash":"audio"},
            {"kind":"marks","path":"ebb/text/en/a#marks","hash":"marks"}
        ]});
        assert_eq!(entries(&dag, &BTreeSet::new()).unwrap().len(), 8);
        let kept = entries(&dag, &BTreeSet::from(["tide".into()])).unwrap();
        assert_eq!(kept.len(), 5);
        assert!(kept.values().any(|entry| entry["hash"] == "marks"));
        assert!(kept.values().any(|entry| entry["hash"] == "image"));
    }

    #[test]
    fn whole_numbers_are_equal_in_both_styles() {
        let same = |a: &str, b: &str| digest(a.as_bytes(), false) == digest(b.as_bytes(), false);
        assert!(same(r#"[{"seconds":379.0}]"#, r#"[{"seconds":379}]"#));
        assert!(!same(r#"[{"seconds":379.5}]"#, r#"[{"seconds":379}]"#));
    }

    #[test]
    fn only_recordings_may_exist_on_the_remote_server_alone() {
        let page = |recording: Value, more: Value| {
            let mut all = vec![json!({"kind":"text","path":"tide/text/en/a","hash":"page",
                "recording":recording})];
            all.extend(more.as_array().unwrap().iter().cloned());
            entries(&json!({ "resources": all }), &BTreeSet::new()).unwrap()
        };
        let home = page(Value::Null, json!([]));
        let remote = page(
            json!({"sound":{"hash":"sound"},"bundle":{"hash":"bundle"}}),
            json!([
                {"kind":"audio","path":"tide/text/en/a#audio","hash":"audio"},
                {"kind":"marks","path":"tide/text/en/a#marks","hash":"marks"},
                {"kind":"text","path":"tide/text/en/b","hash":"page"}
            ]),
        );
        let made = made_remotely(&home, &remote);
        assert_eq!(made.len(), 4);
        assert!(!made.iter().any(|id| id.contains("en/b")));
        // A recording that only the home server has was lost on the way.
        assert!(made_remotely(&remote, &home).is_empty());
    }
}
