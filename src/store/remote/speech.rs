use super::*;
use crate::store::{
    content::{BlobStore, ContentStore},
    db::{generated, lists, statement},
    files::FileStore,
    scripts,
};
use futures_util::StreamExt;
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{
        Message,
        handshake::{client::generate_key, derive_accept_key},
        protocol::Role,
    },
};

pub(super) async fn serve(store: SqliteStore, t: std::sync::Arc<Target>, cmd: String) {
    let mut delay = 30;
    loop {
        let mut wait = delay;
        let result = match Remote::new(&t) {
            Ok(r) => {
                let result = connected(&r, &store, &cmd).await;
                wait = wait.max(r.retry.load(Ordering::Relaxed));
                result
            }
            Err(e) => Err(e),
        };
        if let Err(e) = result {
            tracing::warn!(error=%e,wait,"remote speech disconnected");
        }
        sleep(Duration::from_secs(wait)).await;
        delay = (delay * 2).min(900);
    }
}

const AUTOMATIC_LIMIT: i64 = 300;

// Mirror the remote reservation locally. The negative day belongs to the
// remote consumer, not to reading activity or the home server's own queue.
async fn automatic_available(store: &SqliteStore, day: i64) -> Result<bool, String> {
    let used: Option<(i64,)> = store
        .db()
        .row(generated(
            "remote_automatic_used",
            "SELECT requests FROM usage_day WHERE day=?1".into(),
            vec![(-day).into()],
        ))
        .await?;
    Ok(used.is_none_or(|(count,)| count < AUTOMATIC_LIMIT))
}

async fn reserve_automatic(store: &SqliteStore, day: i64) -> Result<bool, String> {
    let sql = "INSERT INTO usage_day VALUES(?1,1,0,0,0,0)
        ON CONFLICT(day) DO UPDATE SET requests=requests+1 WHERE requests<?2";
    let changed = store
        .db()
        .execute(generated(
            "remote_automatic_reserve",
            sql.into(),
            vec![(-day).into(), AUTOMATIC_LIMIT.into()],
        ))
        .await?;
    Ok(changed == 1)
}

async fn claim(r: &Remote, s: &SqliteStore, interactive: bool) -> Result<Value, String> {
    let automatic = automatic_available(s, now_millis() / 86_400_000).await?;
    let result = r
        .post(
            "speech",
            json!({"op":"claim","interactive":interactive,"automatic":automatic}),
        )
        .await?;
    let job = &result["job"];
    if job["automatic"] == 1 && !reserve_automatic(s, now_millis() / 86_400_000).await? {
        let k = key(job)?;
        let lease = json!({
            "op":"release","key":[k[0],k[1],k[2],k[3],job["profile"]],
            "token":job["lease_token"]
        });
        r.post("speech", lease).await?;
        return Ok(Value::Null);
    }
    Ok(result)
}

fn capabilities(kokoro: bool, default: Option<String>) -> Value {
    let voices = if kokoro {
        vec!["kokoro:af_heart", "kokoro:af_bella"]
    } else {
        vec![]
    };
    json!({"op":"voices","installed_voices":voices,"default_voice":default})
}

async fn connected(r: &Remote, s: &SqliteStore, cmd: &str) -> Result<(), String> {
    // Share HTTP TLS, redaction and redirect policy with the machine routes.
    let key = generate_key();
    let response = r
        .send(
            r.client
                .get(format!("{}/ws", r.base))
                .header("connection", "Upgrade")
                .header("upgrade", "websocket")
                .header("sec-websocket-version", "13")
                .header("sec-websocket-key", &key),
        )
        .await?;
    let accept = derive_accept_key(key.as_bytes());
    if response.status() != 101
        || response
            .headers()
            .get("sec-websocket-accept")
            .is_none_or(|v| v != accept.as_str())
    {
        return Err("LiveHub upgrade refused".into());
    }
    let mut socket = WebSocketStream::from_raw_socket(
        response.upgrade().await.map_err(error)?,
        Role::Client,
        None,
    )
    .await;
    // Match the home reader's speech_api and bootstrap environment.
    r.post(
        "speech",
        capabilities(
            std::env::var_os("LIVEVIEW_KOKORO_TTS_CMD").is_some(),
            std::env::var("LIVEVIEW_TTS_VOICE")
                .ok()
                .filter(|v| !v.is_empty()),
        ),
    )
    .await?;
    let mut daily = tokio::time::interval(Duration::from_secs(86400));
    loop {
        tokio::select! {
            _=daily.tick()=>{},
            frame=socket.next()=>match frame{
                Some(Ok(Message::Text(text)))=>{
                    let event:Value=serde_json::from_str(&text).map_err(error)?;
                    if event["type"]!="SpeechQueued"{continue}
                }
                Some(Ok(Message::Close(_)))|None|Some(Err(_))=>return Err("LiveHub closed".into()),
                _=>continue
            }
        }
        // An explicit request should not wait behind archive uploads.
        loop {
            let claim = claim(r, s, true).await?;
            if claim["job"].is_null() {
                break;
            }
            work(r, s, cmd, &claim).await?;
        }
        missing(r, s, true).await?;
        loop {
            // The shared claim query sorts by priority and checks the switch.
            // The Worker also reserves an automatic slot atomically with claim.
            let claim = claim(r, s, false).await?;
            if claim["job"].is_null() {
                break;
            }
            work(r, s, cmd, &claim).await?;
        }
    }
}

fn key(row: &Value) -> Result<[&str; 4], String> {
    let get = |name: &str| row[name].as_str().ok_or("missing chapter key");
    Ok([
        get("book_slug")?,
        get("rendition")?,
        get("lang")?,
        get("rel_path")?,
    ])
}
#[derive(sqlx::FromRow)]
struct Recording {
    content_hash: String,
    speech_hash: Option<String>,
    audio_hash: Option<String>,
    audio_voice: Option<String>,
    marks_hash: Option<String>,
    audio_speech_hash: Option<String>,
}
async fn local(s: &SqliteStore, k: [&str; 4]) -> Result<Option<Recording>, String> {
    s.db()
        .row(statement("remote_recording").chapter(k[0], k[1], k[2], k[3]))
        .await
}
async fn upload(r: &Remote, s: &SqliteStore, h: &str) -> Result<(), String> {
    let mime = s.get_asset(h).await?.ok_or("missing local recording")?.mime;
    let data = s.files().get(h).await?;
    // Home GC has no knowledge of remote references.
    FileStore::open(&s.db().dir().join("remote-objects"))?
        .put_if_absent(h, data.clone(), &mime)
        .await?;
    let present = r
        .post("speech", json!({"op":"read","statement":["asset_live",h]}))
        .await?;
    if present == json!([]) {
        r.put(h, &mime, data).await?
    }
    Ok(())
}

pub(super) async fn missing(r: &Remote, s: &SqliteStore, queue: bool) -> Result<(), String> {
    let list = r.post("speech", json!({"op":"missing"})).await?;
    let mut jobs = vec![];
    if list.as_array().is_some_and(Vec::is_empty) {
        return Ok(());
    }
    let state = r
        .post("speech", json!({"op":"read","statement":["state"]}))
        .await?;
    let revision = &state[0]["policy_revision"];
    for c in list.as_array().ok_or("invalid missing list")? {
        let k = key(c)?;
        let Some(row) = local(s, k).await? else {
            continue;
        };
        if c["content_hash"] != row.content_hash {
            continue;
        }
        let script = &c["speech_hash"];
        if c["audio_hash"].is_null()
            && let Some(h) = row.audio_hash.as_deref()
            && (row.audio_speech_hash.is_none()
                || row.audio_speech_hash.as_ref() == row.speech_hash.as_ref())
        {
            if !r.enabled(k[0]).await? {
                continue;
            }
            let voice = row.audio_voice.as_deref().unwrap_or("");

            upload(r, s, h).await?;
            if !script.is_null()
                && row.audio_speech_hash.as_deref() == script.as_str()
                && let Some(marks) = row.marks_hash.as_deref()
            {
                upload(r, s, marks).await?;
                r.post(
                    "speech",
                    json!({
                        "op":"attach","key":k,"audio":h,"marks":marks,
                        "script":script,"voice":voice,"revision":revision
                    }),
                )
                .await?;
            } else {
                r.post(
                    "speech",
                    json!({
                        "op":"archive","key":k,"audio":h,
                        "content":row.content_hash,"voice":voice
                    }),
                )
                .await?;
            }
        } else if queue && let Some(hash) = row.speech_hash {
            if script.is_null() {
                r.post(
                    "speech",
                    json!({"op":"script","key":k,"body":c["body_hash"],"script":hash}),
                )
                .await?;
            } else if script != &hash {
                continue;
            }
            // The Worker resolves default recipes again from its own policy at claim.
            jobs.push(json!([k[0], k[1], k[2], k[3], "", "", hash, 0, 1]));
        }
    }
    for list in lists(jobs) {
        let jobs: Value = serde_json::from_str(&list).map_err(error)?;
        r.post(
            "speech",
            json!({"op":"enqueue","revision":revision,"jobs":jobs}),
        )
        .await?;
    }
    Ok(())
}

async fn work(r: &Remote, s: &SqliteStore, cmd: &str, claim: &Value) -> Result<(), String> {
    let job = &claim["job"];
    let k = key(job)?;
    let hash = job["speech_hash"].as_str().ok_or("missing script")?;
    let recipe = job["recipe"].as_str().ok_or("missing recipe")?;
    let mut request =
        json!({"key":[k[0],k[1],k[2],k[3],job["profile"]],"token":job["lease_token"],"op":"renew"});
    // Revalidate before any provider process starts and again before upload.
    r.post("speech", request.clone()).await?;
    let make = async {
        if job["profile"] == ""
            && let Some(row) = local(s, k).await?
            && row.audio_speech_hash.as_deref() == Some(hash)
            && row.audio_voice.as_deref() == Some(recipe)
            && let (Some(a), Some(m)) = (row.audio_hash, row.marks_hash)
        {
            return Ok((a, m));
        }
        let texts = scripts::unpack(&s.scripts().get(hash).await?)?;
        crate::server::synthesis::synthesize_chapter(s, s.files(), cmd, recipe, &texts).await
    };
    tokio::pin!(make);
    let made = loop {
        tokio::select! {
            result=&mut make=>break result,
            _=sleep(Duration::from_secs(30))=>{r.post("speech",request.clone()).await?;}
        }
    };
    match made {
        Err(_) => request["op"] = json!("fail"),
        Ok((audio, marks)) => {
            for h in [&audio, &marks] {
                r.post("speech", request.clone()).await?;
                upload(r, s, h).await?;
            }
            request["op"] = json!("finish");
            request["audio"] = json!(audio);
            request["marks"] = json!(marks);
            request["revision"] = claim["revision"].clone();
            request["voice"] = json!(recipe);
        }
    }
    r.post("speech", request).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn automatic_reservations_survive_restart_and_reset_on_the_next_day() {
        let dir = tempfile::tempdir().unwrap();
        let store = SqliteStore::open(dir.path()).await.unwrap();
        for _ in 0..299 {
            assert!(reserve_automatic(&store, 100).await.unwrap());
        }
        let (a, b) = tokio::join!(
            reserve_automatic(&store, 100),
            reserve_automatic(&store, 100)
        );
        assert_ne!(a.unwrap(), b.unwrap());
        drop(store);
        let store = SqliteStore::open(dir.path()).await.unwrap();
        assert!(!automatic_available(&store, 100).await.unwrap());
        assert!(!reserve_automatic(&store, 100).await.unwrap());
        assert!(automatic_available(&store, 101).await.unwrap());
        assert!(reserve_automatic(&store, 101).await.unwrap());
    }

    #[test]
    fn advertise_only_the_installed_home_voices() {
        assert_eq!(capabilities(false, None)["installed_voices"], json!([]));
        assert_eq!(
            capabilities(true, Some("zh-CN-XiaoxiaoNeural".into())),
            json!({"op":"voices","installed_voices":["kokoro:af_heart","kokoro:af_bella"],"default_voice":"zh-CN-XiaoxiaoNeural"})
        );
    }
}
