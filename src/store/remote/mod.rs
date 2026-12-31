//! Home is the writer of content. The Worker owns its reading state and queue.
mod backup;
mod compare;
mod publish;
mod speech;

use super::sqlite::{SqliteStore, now_millis};
use crate::cli::StoreArgs;
use reqwest::{
    Client, Response,
    header::{AUTHORIZATION, HeaderValue},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tokio::time::sleep;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Target {
    address: String,
    credential_file: PathBuf,
}

#[derive(clap::Subcommand, Debug, Clone)]
pub enum Action {
    /// Reconcile immediately, returning any failure to the caller.
    Publish(StoreArgs),
    /// Show the background publisher's last result.
    Status(StoreArgs),
    /// Write a new SQLite file with all shared tables.
    Backup { file: PathBuf },
    /// Check a backup offline.
    Verify { file: PathBuf },
    /// Compare a slice of both DAGs against the home HTTP origin.
    Compare {
        #[arg(long)]
        home: String,
        #[arg(long)]
        session_file: Option<PathBuf>,
        #[arg(long, default_value = "250")]
        limit: usize,
        checkpoint: PathBuf,
    },
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn bearer(file: &Path) -> Result<HeaderValue, String> {
    if !file.is_absolute() {
        return Err("credential path must be absolute".into());
    }
    crate::auth::config::check_private(file)?;
    let s = std::fs::read_to_string(file).map_err(error)?;
    let key = s.trim_end();
    if key.is_empty() || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("invalid credential file".into());
    }
    let mut h =
        HeaderValue::from_str(&format!("Bearer {key}")).map_err(|_| "invalid credential")?;
    h.set_sensitive(true);
    Ok(h)
}

fn origin(address: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(address).map_err(|_| "invalid server origin")?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
    if !(url.scheme() == "https" || local && url.scheme() == "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("expected HTTPS origin (HTTP allowed only on loopback)".into());
    }
    Ok(url.origin().ascii_serialization())
}

struct Remote {
    base: String,
    client: Client,
    auth: HeaderValue,
    retry: AtomicU64,
}
impl Remote {
    fn new(t: &Target) -> Result<Self, String> {
        Ok(Self {
            base: origin(&t.address)?,
            auth: bearer(&t.credential_file)?,
            client: Client::builder()
                .http1_only()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(60))
                .build()
                .map_err(error)?,
            retry: AtomicU64::new(0),
        })
    }
    async fn send(&self, req: reqwest::RequestBuilder) -> Result<Response, String> {
        let res = req
            .header(AUTHORIZATION, self.auth.clone())
            .send()
            .await
            .map_err(|_| "remote connection failed")?;
        if res.status().is_success() || res.status() == 101 {
            return Ok(res);
        }
        let after = res
            .headers()
            .get("retry-after")
            .and_then(|h| h.to_str().ok()?.parse::<u64>().ok())
            .unwrap_or(0)
            .min(86400);
        self.retry.fetch_max(after, Ordering::Relaxed);
        let mode = if res
            .headers()
            .get("x-liveview-mode")
            .is_some_and(|h| h == "saver")
        {
            " saver"
        } else {
            ""
        };
        Err(format!("HTTP {}{mode}, Retry-After {after}", res.status()))
    }
    async fn post(&self, route: &str, v: Value) -> Result<Value, String> {
        let r = self
            .send(
                self.client
                    .post(format!("{}/internal/{route}", self.base))
                    .header("content-type", "application/json")
                    .body(v.to_string()),
            )
            .await?;
        if r.status() == 204 {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&r.bytes().await.map_err(error)?).map_err(error)
    }
    async fn table(&self, name: &str) -> Result<Vec<Value>, String> {
        let mut rows = vec![];
        loop {
            let r = self
                .send(self.client.get(format!(
                    "{}/internal/backup/{name}?offset={}",
                    self.base,
                    rows.len()
                )))
                .await?;
            let page: Vec<Value> =
                serde_json::from_slice(&r.bytes().await.map_err(error)?).map_err(error)?;
            let last = page.len() < 250;
            rows.extend(page);
            if last {
                return Ok(rows);
            }
        }
    }
    // An archive pass can take minutes. Recheck before sending audio,
    // even though the final attachment also checks the switch in D1.
    async fn enabled(&self, book: &str) -> Result<bool, String> {
        let slug = percent_encoding::utf8_percent_encode(book, percent_encoding::NON_ALPHANUMERIC);
        let response = self
            .send(self.client.get(format!("{}/api/speech/{slug}", self.base)))
            .await?;
        let data: Value =
            serde_json::from_slice(&response.bytes().await.map_err(error)?).map_err(error)?;
        data["audio_on"]
            .as_bool()
            .ok_or_else(|| "missing audio switch".into())
    }
    async fn put(&self, hash: &str, mime: &str, data: Vec<u8>) -> Result<(), String> {
        if super::bodies::hash_of(mime, &data)? != hash {
            return Err("object digest mismatch".into());
        }
        self.send(
            self.client
                .put(format!("{}/internal/objects/{hash}", self.base))
                .header("content-type", mime)
                .body(data),
        )
        .await?;
        Ok(())
    }
}

fn save(path: &Path, v: &Value) -> Result<(), String> {
    let mut f =
        tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new("."))).map_err(error)?;
    serde_json::to_writer(&mut f, v).map_err(error)?;
    f.as_file().sync_all().map_err(error)?;
    f.persist(path).map_err(error)?;
    Ok(())
}

pub async fn run(config: Option<&Path>, action: Action) -> Result<(), String> {
    match action {
        Action::Verify { file } => return backup::verify(&file).await,
        Action::Status(ref args) => {
            println!(
                "{}",
                std::fs::read_to_string(args.dir.join("remote-status.json")).map_err(error)?
            );
            return Ok(());
        }
        _ => (),
    }
    let t = crate::load_server_cfg(config)
        .remote
        .ok_or("missing server.remote")?;
    let remote = Remote::new(&t)?;
    match action {
        Action::Publish(args) => publish::once(&remote, &SqliteStore::open(&args.dir).await?).await,
        Action::Backup { file } => backup::copy(&remote, &file).await,
        Action::Compare {
            home,
            session_file,
            limit,
            checkpoint,
        } => {
            compare::run(
                &remote,
                &origin(&home)?,
                session_file.as_deref(),
                limit,
                &checkpoint,
            )
            .await
        }
        _ => unreachable!(),
    }
}

pub fn spawn(store: SqliteStore, t: Target, command: Option<String>) {
    let target = std::sync::Arc::new(t);
    if let Some(command) = command {
        tokio::spawn(speech::serve(store.clone(), target.clone(), command));
    }
    tokio::spawn(async move {
        let mut done = None;
        let mut delay = 30;
        let path = store.db().dir().join("remote-status.json");
        if let Ok(bytes) = std::fs::read(&path)
            && let Ok(status) = serde_json::from_slice::<Value>(&bytes)
            && let Some(retry_at) = status["retry_at"].as_i64()
        {
            let wait = retry_at.saturating_sub(now_millis() / 1000).clamp(0, 86400);
            sleep(Duration::from_secs(wait as u64)).await;
        }
        loop {
            // Only local SQLite is checked while idle. A restart retries even if
            // the previous process died between committing and writing status.
            let Ok(state) = store.state().await else {
                sleep(Duration::from_secs(5)).await;
                continue;
            };
            let deployment = state.deployment();
            if deployment.0.is_none() || done.as_ref() == Some(&deployment) {
                sleep(Duration::from_secs(2)).await;
                continue;
            }
            let mut wait = 0;
            let result = match Remote::new(&target) {
                Ok(r) => {
                    let outcome = publish::once(&r, &store).await;
                    wait = r.retry.load(Ordering::Relaxed);
                    outcome
                }
                Err(e) => Err(e),
            };
            if let Err(e) = &result {
                wait = wait.max(delay);
                delay = (delay * 2).min(900);
                tracing::warn!(error=%e,wait,"remote publish deferred");
            } else {
                done = Some(deployment.clone());
                delay = 30;
            }
            if let Err(e) = save(
                &path,
                &json!({"root":deployment.0,"checked_at":now_millis(),"error":result.err(),"retry_seconds":wait,"retry_at":now_millis()/1000+wait as i64}),
            ) {
                tracing::warn!(error=%e,"remote status unavailable");
            }
            sleep(Duration::from_secs(wait)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restrict_service_credentials_to_private_files_and_origins() {
        assert!(origin("http://example.org").is_err());
        assert!(origin("https://user@example.org").is_err());
        assert!(origin("https://example.org/path").is_err());
        assert!(origin("https://example.org/").is_ok());
        assert!(origin("http://127.0.0.1:1234").is_ok());
        assert!(bearer(Path::new("relative")).is_err());
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), "private-value\n").unwrap();
        let header = bearer(file.path()).unwrap();
        assert!(header.is_sensitive());
        assert!(!format!("{header:?}").contains("private-value"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(file.path(), std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(bearer(file.path()).is_err());
        }
    }
}
