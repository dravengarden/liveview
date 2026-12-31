//! Server bootstrap: environment loading, application state
//! construction for the deployed server and the filesystem preview, the
//! reload after a sync, and `[server]` config resolution.

use super::*;

/// Build APM destinations only after establishing the ingest auth policy.
fn build_apm_sink(telemetry: Option<&telemetry::Exporter>) -> Option<ApmSink> {
    configure_apm(telemetry, |key| std::env::var(key).ok())
}

pub(super) fn configure_apm(
    telemetry: Option<&telemetry::Exporter>,
    read_env: impl Fn(&str) -> Option<String>,
) -> Option<ApmSink> {
    let env = |key| read_env(key).filter(|v| !v.is_empty());
    let base = env("LIVEVIEW_APM_VL_URL");
    if base.is_none() && telemetry.is_none() {
        return None;
    }
    let allow_unauthenticated = env("LIVEVIEW_APM_ALLOW_UNAUTHENTICATED")
        .is_some_and(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
    let token = match env("LIVEVIEW_APM_TOKEN_FILE") {
        Some(f) => match std::fs::read_to_string(&f) {
            Ok(s) => Some(s.trim().to_string()).filter(|s| !s.is_empty()),
            Err(e) => {
                tracing::warn!(error = %e, file = %f, "apm disabled because token file is unreadable");
                return None;
            }
        },
        None => env("LIVEVIEW_APM_TOKEN"),
    };
    if token.is_none() && !allow_unauthenticated {
        tracing::warn!(
            "apm disabled without a token; explicitly allow unauthenticated ingest to override"
        );
        return None;
    }
    let victoria_logs = if let Some(base) = base {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .map_err(|e| tracing::warn!(error = %e, "apm http client build failed"))
            .ok()?;
        let vl_url = format!(
            "{base}?_msg_field=_msg&_time_field=client_ts&_stream_fields=device_id,event_type"
        );
        Some(server::state::VictoriaLogsSink { client, vl_url })
    } else {
        None
    };
    Some(ApmSink {
        victoria_logs,
        otlp: telemetry.map(telemetry::Exporter::apm_queue),
        token,
    })
}

/// Reload the catalog after each `liveview sync` and send the new sidebar tree,
/// so that open readers refresh. `seen` is the deployment that the current
/// catalog was loaded from. SQLite tells another process nothing about a write,
/// but it counts them, so a look each second costs almost nothing.
pub(crate) fn spawn_reload_watcher(
    state: SharedState,
    store: SqliteStore,
    mut seen: (Option<String>, i64),
) {
    tokio::spawn(async move {
        loop {
            match watch_deployments(&state, &store, &mut seen).await {
                Ok(never) => match never {},
                Err(e) => tracing::warn!(error = %e, "watch for deployments failed"),
            }
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
    });
}

async fn watch_deployments(
    state: &AppState,
    store: &SqliteStore,
    seen: &mut (Option<String>, i64),
) -> Result<std::convert::Infallible, String> {
    let mut watch = store.db().watch().await?;
    let mut look = true;
    loop {
        if look {
            let deployment = store.state().await?.deployment();
            if deployment != *seen {
                reload_catalog(state).await?;
                *seen = deployment;
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        look = watch.changed().await?;
    }
}

async fn reload_catalog(state: &AppState) -> Result<(), String> {
    state.reload_catalog().await?;
    broadcast_tree(state).await;
    tracing::info!("catalog reloaded after sync");
    Ok(())
}

/// Broadcast the current text sidebar tree as a `TreeUpdate` (the same shape
/// the old file-watcher sent) so connected clients refresh after a sync.
pub(crate) async fn broadcast_tree(state: &AppState) {
    if let Some(frame) = crate::server::ws::current_tree_message(state).await {
        let _ = state.tx.send(frame);
    }
}

/// The adapter command for speech, empty when only the local voices are set up.
pub(crate) fn speech_command() -> Option<String> {
    env_var("LIVEVIEW_EDGE_TTS_CMD")
        .or_else(|| env_var("LIVEVIEW_KOKORO_TTS_CMD").map(|_| String::new()))
}

fn env_var(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|value| !value.is_empty())
}

/// The state of a server over the given stores, with its settings from the
/// environment.
pub(crate) fn app_state(
    store: Arc<dyn crate::store::content::ContentStore>,
    obj: Arc<dyn crate::store::content::BlobStore>,
    catalog: Catalog,
    tts_cmd: Option<String>,
    apm: Option<ApmSink>,
) -> SharedState {
    let (tx, _rx) = broadcast::channel::<String>(64);
    Arc::new(AppState {
        tx,
        store,
        obj,
        catalog: RwLock::new(catalog),
        catalog_load: Default::default(),
        dag_cache: Default::default(),
        list_pack_cache: Default::default(),
        sizes_cache: Default::default(),
        contents_durations: Default::default(),
        tts_cmd,
        tts_voice: env_var("LIVEVIEW_TTS_VOICE"),
        book_end_phrases: load_book_end_phrases(),
        book_end_cue: Default::default(),
        audio_synth_locks: Default::default(),
        apm,
    })
}

pub(crate) async fn run(
    cli: Cli,
    server: config::ServerCfg,
    telemetry: Option<&telemetry::Exporter>,
) {
    // The config's [server] block supplies host/port/open; content comes from
    // the stores, not the filesystem.
    let host = cli.host.clone().unwrap_or(server.host);
    let port = cli.port.or(server.port);
    let should_open = cli.open || server.open;

    let Some(dir) = std::env::var_os("LIVEVIEW_STORE_DIR").filter(|dir| !dir.is_empty()) else {
        eprintln!("content store config error: LIVEVIEW_STORE_DIR not set");
        std::process::exit(2);
    };
    // The deployment is read before the catalog, so a sync in between is seen
    // as a change and not missed.
    let opened = async {
        let content = SqliteStore::open(Path::new(&dir)).await?;
        let deployment = content.state().await?.deployment();
        let catalog = Catalog::load(&content).await?;
        Ok::<_, String>((content, deployment, catalog))
    };
    let (content, deployment, catalog) = match opened.await {
        Ok(opened) => opened,
        Err(e) => {
            eprintln!("open content store: {e}");
            std::process::exit(2);
        }
    };
    tracing::info!(name: "catalog.loaded", books = catalog.books.len(), "catalog loaded");
    let store: Arc<dyn crate::store::content::ContentStore> = Arc::new(content.clone());
    let obj: Arc<dyn crate::store::content::BlobStore> = Arc::new(content.files().clone());

    let state = app_state(
        store,
        obj,
        catalog,
        speech_command(),
        build_apm_sink(telemetry),
    );

    // Make the queued audio only when an operator enabled a speech adapter.
    if let Some(command) = state.tts_cmd.clone() {
        crate::server::speech_worker::spawn(content.clone(), command, state.tx.clone());
    } else {
        tracing::info!("speech synthesis disabled (no adapter is configured)");
    }

    if let Some(target) = server.remote {
        store::remote::spawn(content.clone(), target, state.tts_cmd.clone());
    }
    spawn_reload_watcher(state.clone(), content, deployment);

    let app = match build_app(state).await {
        Ok(app) => app,
        Err(error) => {
            eprintln!("http policy: {error}");
            std::process::exit(2);
        }
    };
    serve_app(app, host, port, should_open).await;
}

/// `liveview preview` — serve ONE local corpus from the filesystem (no
/// content store, no `sync`), rendering each chapter on demand with the SAME engines
/// as the deployed server. The reader URLs `liveview targets` emits resolve
/// here, so the chart-review visual QA needs no deploy.
pub(crate) async fn run_preview(args: cli::PreviewArgs) -> Result<(), String> {
    let resolved = resolve_config(args.config.as_deref())?;
    let host = args.host.clone().unwrap_or_else(|| resolved.host.clone());
    let book_count = resolved.books.len();

    // One FsStore instance backs BOTH traits: as `ContentStore` it renders
    // chapters + builds the catalog/tree; as `BlobStore` it serves the in-memory
    // assets it cached — so api_raw fetches the same bytes api_file referenced.
    let fs = Arc::new(crate::store::fs::FsStore::new(resolved.books));
    let store: Arc<dyn crate::store::content::ContentStore> = fs.clone();
    let obj: Arc<dyn crate::store::content::BlobStore> = fs;

    let catalog = Catalog::load(store.as_ref()).await?;
    tracing::info!(name: "preview.catalog.loaded", books = book_count, "filesystem preview — corpus resolved");

    // Preview accepts and discards client APM batches.
    let state = app_state(store, obj, catalog, env_var("LIVEVIEW_EDGE_TTS_CMD"), None);

    let app = build_app(state).await?;
    serve_app(app, host, args.port, args.open).await;
    Ok(())
}

/// Load the `[server]` settings (host/port/open) from the config WITHOUT
/// resolving the corpus — the server is filesystem-free (no /home access under
/// `ProtectHome`). Any load error falls back to defaults; the systemd unit
/// passes `--host`/`--port` explicitly anyway.
pub(crate) fn load_server_cfg(config: Option<&Path>) -> config::ServerCfg {
    let path = match config {
        Some(p) => Some(p.to_path_buf()),
        None => std::env::current_dir().ok().and_then(|d| auto_discover(&d)),
    };
    let Some(path) = path else {
        return config::ServerCfg::default();
    };
    match Config::load(&path) {
        Ok(c) => c.server,
        Err(e) => {
            tracing::warn!(error = %e, "config load failed; using server defaults");
            config::ServerCfg::default()
        }
    }
}

/// Resolve a corpus config: explicit path → cwd auto-discovery → implicit
/// single-mount fallback. Used by `liveview sync` (which needs the full corpus).
pub(crate) fn resolve_config(config: Option<&Path>) -> Result<Resolved, String> {
    if let Some(path) = config {
        return load_explicit(path);
    }
    let cwd = std::env::current_dir().map_err(|e| format!("cwd: {e}"))?;
    if let Some(path) = auto_discover(&cwd) {
        tracing::info!("auto-discovered config: {}", path.display());
        return load_explicit(&path);
    }
    tracing::info!("no config found — falling back to implicit single-mount over cwd");
    implicit_resolved(&cwd)
}

pub(crate) fn load_explicit(path: &Path) -> Result<Resolved, String> {
    let cfg = Config::load(path)?;
    let abs = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let dir = abs
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    cfg.resolve(&dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::testing::Fixture;

    #[tokio::test]
    async fn a_running_server_notices_a_sync() {
        let store = Fixture::new().await;
        store.book("tide").await;
        let content = store.reopen().await;
        let deployment = content.state().await.unwrap().deployment();
        let catalog = Catalog::load(&content).await.unwrap();
        // A sync between the start of the server and its first look.
        store.book("ebb").await;
        let state = app_state(
            Arc::new(content.clone()),
            Arc::new(content.files().clone()),
            catalog,
            None,
            None,
        );
        spawn_reload_watcher(state.clone(), content, deployment);
        let lists = async |books: usize| {
            for _ in 0..200 {
                if state.catalog.read().await.books.len() == books {
                    return true;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            false
        };
        assert!(lists(2).await);
        store.book("neap").await;
        assert!(lists(3).await);
    }
}
