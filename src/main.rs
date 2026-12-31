mod artwork;
mod audio_optimize;
mod auth;
mod bootstrap;
mod check;
mod cli;
mod commands;
mod config;
mod content;
mod dag_check;
mod http;
mod interactive_view;
mod library;
mod server;
mod shared;
mod speech;
mod store;
mod sync;
mod tags;
mod telemetry;

use axum::http::{HeaderMap, header};
use bootstrap::*;
use clap::Parser;
use cli::{Cli, Command};
use commands::*;
use config::{Config, Resolved, auto_discover, implicit_resolved};
use http::audio::load_book_end_phrases;
use http::*;
use server::catalog::Catalog;
pub(crate) use server::encoding::{AUDIO_ENCODING_VERSION, AUDIO_VARIANT, transcode_audio};
use server::state::{ApmSink, AppState, SharedState};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use store::content::ContentStore;
use store::sqlite::SqliteStore;
use tokio::sync::{RwLock, broadcast};
use tracing_subscriber::{EnvFilter, layer::SubscriberExt, util::SubscriberInitExt};

fn main() {
    let cli = Cli::parse();

    let filter = if cli.verbose {
        EnvFilter::new("debug")
    } else {
        EnvFilter::new("info")
    };
    let telemetry = match &cli.command {
        None => telemetry::Exporter::from_env(false),
        Some(Command::Preview(_)) => telemetry::Exporter::from_env(true),
        _ => None,
    };
    let runtime = telemetry
        .as_ref()
        .map(|_| tokio::runtime::Runtime::new().expect("Failed to create tokio runtime"));
    if let Some(layer) = telemetry
        .as_ref()
        .zip(runtime.as_ref())
        .map(|(exporter, rt)| exporter.tracing_layer(rt))
    {
        tracing_subscriber::registry()
            .with(filter)
            .with(tracing_subscriber::fmt::layer())
            .with(layer)
            .init();
    } else {
        tracing_subscriber::fmt().with_env_filter(filter).init();
    }

    // Only the v2 checker starts a local worker runtime.
    if let Some(Command::Check(args)) = cli.command.clone() {
        let code = check::run(&args);
        std::process::exit(code);
    }

    // `liveview gate` — offline production policy over checker + narration
    // diagnostics. It runs before Tokio like the underlying deterministic passes.
    if let Some(Command::Gate(args)) = cli.command.clone() {
        std::process::exit(check::gate::run(&args));
    }

    // `liveview targets` is likewise synchronous (resolve corpus → list charts).
    if let Some(Command::Targets(args)) = cli.command.clone() {
        std::process::exit(run_targets(&args));
    }

    // `liveview narrate-audit` — offline read-aloud playability dry-run (no model
    // calls, no synth), so it runs before the tokio runtime like `check`.
    if let Some(Command::NarrateAudit(args)) = cli.command.clone() {
        std::process::exit(check::readaloud::run(&args.paths, args.format));
    }

    // `liveview narrate-plan` — offline; emit the skill's to-generate narration list.
    if let Some(Command::NarratePlan(args)) = cli.command.clone() {
        std::process::exit(check::readaloud::plan_run(
            &args.paths,
            &args.lang,
            args.format,
        ));
    }

    let rt = runtime
        .unwrap_or_else(|| tokio::runtime::Runtime::new().expect("Failed to create tokio runtime"));

    match cli.command.clone() {
        Some(Command::Remote { action }) => {
            if let Err(error) = rt.block_on(store::remote::run(cli.config.as_deref(), action)) {
                eprintln!("remote: {error}");
                std::process::exit(1);
            }
        }
        Some(Command::Render {
            files,
            lang,
            jobs,
            body_v2,
        }) => {
            let success = rt.block_on(content::document::run(files, lang, jobs.get(), body_v2));
            if !success {
                std::process::exit(1);
            }
        }
        // `liveview sync` — publish the corpus to the store.
        Some(Command::Dir(args)) => {
            if let Err(error) = rt.block_on(run_dir(args)) {
                eprintln!("dir error: {error}");
                std::process::exit(1);
            }
        }
        Some(Command::Sync(args)) => {
            if let Err(e) = rt.block_on(run_sync(args)) {
                eprintln!("sync error: {e}");
                std::process::exit(1);
            }
        }
        Some(Command::AudioOptimize(args)) => {
            if let Err(e) = rt.block_on(run_audio_optimize(args)) {
                eprintln!("audio-optimize error: {e}");
                std::process::exit(1);
            }
        }
        // `liveview check` / `targets` are handled (and exit) above, before the
        // runtime is built — they never reach this match.
        Some(Command::Check(_)) => unreachable!("check handled before the tokio runtime"),
        Some(Command::Gate(_)) => unreachable!("gate handled before the tokio runtime"),
        Some(Command::Targets(_)) => unreachable!("targets handled before the tokio runtime"),
        Some(Command::NarrateAudit(_)) => {
            unreachable!("narrate-audit handled before the tokio runtime")
        }
        Some(Command::NarratePlan(_)) => {
            unreachable!("narrate-plan handled before the tokio runtime")
        }
        // `liveview preview` — serve ONE local corpus from the filesystem (no
        // store, no sync), rendering on demand. For local QA / chart-review.
        Some(Command::Preview(args)) => {
            if let Err(e) = rt.block_on(run_preview(args)) {
                eprintln!("preview error: {e}");
                std::process::exit(2);
            }
        }
        // `liveview sessions` — list or revoke sign-in sessions.
        Some(Command::Sessions(args)) => {
            if let Err(e) = rt.block_on(auth::run_sessions(&args)) {
                eprintln!("sessions error: {e}");
                std::process::exit(1);
            }
        }
        // `liveview import-store` — fill a new store from a PostgreSQL export.
        Some(Command::ImportStore(args)) => {
            if let Err(e) = rt.block_on(run_import_store(args)) {
                eprintln!("import-store error: {e}");
                std::process::exit(1);
            }
        }
        // `liveview export-reader` — the reader's own state as JSON.
        Some(Command::ExportReader(args)) => {
            if let Err(e) = rt.block_on(run_export_reader(args)) {
                eprintln!("export-reader error: {e}");
                std::process::exit(1);
            }
        }
        // `liveview tasks` — inspect / retry the async audio queue.
        Some(Command::Tasks(args)) => {
            if let Err(e) = rt.block_on(run_tasks(args)) {
                eprintln!("tasks error: {e}");
                std::process::exit(1);
            }
        }
        // Default — run the server. It reads only the `[server]` block (host /
        // port / open) from the config; content comes from the store, so it
        // never resolves or touches the corpus filesystem.
        None => {
            let server = load_server_cfg(cli.config.as_deref());
            rt.block_on(run(cli, server, telemetry.as_ref()));
        }
    }
}
