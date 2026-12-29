//! Runners for the CLI subcommands that are not the server itself.

use super::*;

/// `liveview targets` entry point: resolve the corpus, emit each chart's render
/// target. Returns the process exit code (2 on resolve/read failure, else 0).
pub(crate) fn run_targets(args: &cli::TargetsArgs) -> i32 {
    let resolved = match resolve_config(args.config.as_deref()) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("targets: {e}");
            return 2;
        }
    };
    let targets = match check::targets::collect(&resolved, &args.base_url, args.book.as_deref()) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("targets: {e}");
            return 2;
        }
    };
    match args.format {
        cli::OutputFormat::Json => {
            println!(
                "{}",
                serde_json::to_string_pretty(&targets).unwrap_or_else(|_| "[]".to_string())
            );
        }
        cli::OutputFormat::Human => {
            for t in &targets {
                let kind = serde_json::to_value(t.kind)
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_string))
                    .unwrap_or_default();
                println!(
                    "{}/{} {}:{}  {}#{}  {}",
                    t.book, t.lang, t.file, t.line, kind, t.nth, t.page_url
                );
            }
            eprintln!("targets: {} chart(s)", targets.len());
        }
    }
    0
}

/// `liveview sync` entry point: resolve the corpus, gather the settings,
/// publish to the store.
pub(crate) async fn run_sync(args: cli::SyncArgs) -> Result<(), String> {
    let resolved = resolve_config(args.config.as_deref())?;
    let cfg = sync::run::SyncCfg {
        store: args.store.dir,
        tts_voice: args.tts_voice,
        text_audio: args.pregen_text_audio,
        render_version: args.render_version,
        repair: args.repair,
        no_audio: args.no_audio,
    };
    let report = sync::run::run(&resolved, &cfg).await?;
    tracing::info!(
        books = report.books,
        put = report.put,
        enqueued = report.enqueued,
        skipped = report.skipped,
        stale_audio = report.stale_audio,
        dangling_audio = report.dangling_audio,
        deleted = report.deleted,
        orphans_gc = report.orphans_gc,
        check_warnings = report.check_warnings,
        root = %report.root,
        "sync complete"
    );
    let root_short = &report.root[..report.root.len().min(12)];
    println!(
        "sync: {} books, {} put, {} audio queued, {} skipped, {} stale audio, {} missing audio, {} deleted, {} gc'd, {} check warnings, root {root_short}",
        report.books,
        report.put,
        report.enqueued,
        report.skipped,
        report.stale_audio,
        report.dangling_audio,
        report.deleted,
        report.orphans_gc,
        report.check_warnings
    );
    Ok(())
}

pub(crate) async fn run_audio_optimize(args: cli::AudioOptimizeArgs) -> Result<(), String> {
    let store = SqliteStore::open(&args.store.dir).await?;
    let report = audio_optimize::run(&store).await?;
    println!(
        "audio-optimize: {} assets / {} chapter refs promoted, {:.2} GiB MP3 -> {:.2} GiB canonical CAF ({} retranscoded, {} tails preserved); run sync to publish the new root and GC source MP3",
        report.promoted,
        report.chapters,
        report.source_bytes as f64 / 1_073_741_824.0,
        report.canonical_bytes as f64 / 1_073_741_824.0,
        report.retranscoded,
        report.tails,
    );
    Ok(())
}

/// `liveview tasks` entry point: print the audio-generation rollup, or `--retry`
/// re-queues failed tasks.
pub(crate) async fn run_tasks(args: cli::TasksArgs) -> Result<(), String> {
    let store = SqliteStore::open(&args.store.dir).await?;
    if args.retry {
        let n = store.retry_jobs(args.book.as_deref()).await?;
        println!("tasks: re-queued {n} failed task(s)");
        return Ok(());
    }
    let mut rows = store.audio_rollup().await.map_err(|e| e.to_string())?;
    rows.sort_by(|a, z| a.book_slug.cmp(&z.book_slug));
    for r in &rows {
        let who = r.book_slug.as_deref().unwrap_or("(global)");
        println!(
            "  {who:32}  {:>4}/{:<4} done   {:>3} pending   {:>3} failed",
            r.done, r.total, r.pending, r.failed
        );
    }
    if rows.is_empty() {
        println!("tasks: queue empty");
    }
    Ok(())
}

/// `liveview import-store` entry point.
pub(crate) async fn run_import_store(args: cli::ImportStoreArgs) -> Result<(), String> {
    let imported = store::transfer::import(&store::transfer::Import {
        store: &args.store.dir,
        export: &args.export,
        objects: args.objects.as_deref(),
        audio: &args.audio,
    })
    .await?;
    if let Some(file) = &args.dag {
        compare_dag(imported.store(), file).await?;
    }
    println!("import-store: {}", imported.finish().await?);
    Ok(())
}

/// Compare what a server over `store` answers to `/api/dag` with the answer of
/// the earlier server in `file`. The order of the resources means nothing. The
/// lists of a book's voices and contents have other names, because they tell of
/// the audio switch and of unfinished audio; what they are made from is compared
/// row by row in the import.
async fn compare_dag(store: &SqliteStore, file: &Path) -> Result<(), String> {
    let sorted = |bytes: &[u8]| -> Result<serde_json::Value, String> {
        let mut dag: serde_json::Value =
            serde_json::from_slice(bytes).map_err(|e| format!("/api/dag: {e}"))?;
        let resources = dag["resources"].as_array_mut();
        let resources = resources.ok_or("/api/dag: no resources")?;
        for resource in resources.iter_mut() {
            let url = resource["url"].as_str().unwrap_or_default();
            let of_a_book = ["/api/speech/", "/api/contents/"];
            if resource["kind"] == "list" && of_a_book.iter().any(|list| url.starts_with(list)) {
                resource["hash"] = serde_json::Value::Null;
            }
        }
        resources.sort_by_cached_key(ToString::to_string);
        Ok(dag)
    };
    let before = std::fs::read(file).map_err(|e| format!("{}: {e}", file.display()))?;
    let catalog = Catalog::load(store).await?;
    let state = app_state(
        Arc::new(store.clone()),
        Arc::new(store.files().clone()),
        catalog,
        None,
        None,
    );
    let response = api_dag(axum::extract::State(state), HeaderMap::new()).await;
    let after = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .map_err(|e| e.to_string())?;
    let (before, after) = (sorted(&before)?, sorted(&after)?);
    if before == after {
        return Ok(());
    }
    let list = |dag: &serde_json::Value| -> std::collections::BTreeSet<String> {
        let resources = dag["resources"].as_array().into_iter().flatten();
        resources.map(ToString::to_string).collect()
    };
    let (old, new) = (list(&before), list(&after));
    let mut text = format!(
        "the new store answers another /api/dag: root {} instead of {}",
        after["root"], before["root"]
    );
    for (sign, resource) in old
        .difference(&new)
        .map(|resource| ('-', resource))
        .chain(new.difference(&old).map(|resource| ('+', resource)))
        .take(20)
    {
        text.push_str(&format!("\n  {sign} {resource}"));
    }
    Err(text)
}

/// `liveview export-reader` entry point.
pub(crate) async fn run_export_reader(args: cli::ExportReaderArgs) -> Result<(), String> {
    let store = SqliteStore::open(&args.store.dir).await?;
    let state = store.reader_state().await?;
    let text = serde_json::to_string(&state).map_err(|e| e.to_string())?;
    std::fs::write(&args.file, text + "\n")
        .map_err(|e| format!("write {}: {e}", args.file.display()))
}

pub(crate) async fn run_dir(args: cli::DirArgs) -> Result<(), String> {
    let mut headers = HeaderMap::new();
    if let Some(token) = args.token {
        headers.insert(
            header::AUTHORIZATION,
            format!("Bearer {token}")
                .parse()
                .map_err(|_| "Invalid access token")?,
        );
    }
    let client = reqwest::Client::builder()
        .default_headers(headers)
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("{}/api/library", args.server.trim_end_matches('/'));
    let response = match args.command {
        cli::DirCommand::Tree => client.get(url).send().await,
        cli::DirCommand::Apply { plan, dry_run } => {
            let bytes = std::fs::read(plan).map_err(|e| e.to_string())?;
            let mut change: library::Change = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
            change.dry_run |= dry_run;
            client.post(url).header("Content-Type", "application/json").body(serde_json::to_vec(&change).map_err(|e| e.to_string())?).send().await
        }
        cli::DirCommand::Undo { revision, expected_revision } => client.post(url).header("Content-Type", "application/json").body(serde_json::json!({"revision":expected_revision,"operations":[],"undo_revision":revision}).to_string()).send().await,
    }.map_err(|e| e.to_string())?;
    let status = response.status();
    let body = response.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("{status}: {body}"));
    }
    println!("{body}");
    Ok(())
}
