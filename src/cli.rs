use clap::{Args, Parser, Subcommand, ValueEnum};
use std::path::PathBuf;

/// liveview - LiveView
///
/// A reader for Markdown books, documentation and audiobooks: a local
/// filesystem preview, a content checker, the incremental `sync` deploy, and
/// the server. Driven by a config file declaring one or more
/// books, each with its own sources, filters and ordering.
///
/// Config formats supported: `.toml`, `.yaml` / `.yml`, `.json`. Format is
/// inferred from the file extension.
///
/// Config resolution order:
///   1. `--config <path>` if given.
///   2. `liveview.{toml,yaml,yml,json}` in the current directory.
///   3. Implicit fallback — single mount over `.` with built-in include
///      / exclude defaults (handy for ad-hoc previews).
#[derive(Parser, Debug, Clone)]
#[command(name = "liveview", version, about, long_about = None)]
pub struct Cli {
    /// Subcommand. Omitted ⇒ run the server (the default).
    #[command(subcommand)]
    pub command: Option<Command>,

    /// Path to a TOML / YAML / JSON config. Overrides auto-discovery.
    #[arg(short, long)]
    pub config: Option<PathBuf>,

    /// Bind port. Overrides `server.port` from the config; if neither sets a
    /// port, auto-picks starting at 4159.
    #[arg(short, long)]
    pub port: Option<u16>,

    /// Bind host. Overrides `server.host` from the config.
    #[arg(long)]
    pub host: Option<String>,

    /// Open the browser once the server is up.
    #[arg(short, long)]
    pub open: bool,

    /// Verbose tracing (`debug` level instead of `info`).
    #[arg(short, long)]
    pub verbose: bool,
}

#[derive(Subcommand, Debug, Clone)]
// `Sync` carries many flags and is much larger than `Check`; this enum is parsed once at startup and immediately destructured, so
// the size difference has no runtime cost worth boxing for.
#[allow(clippy::large_enum_variant)]
pub enum Command {
    /// Operate the optional server.remote copy.
    Remote {
        #[command(subcommand)]
        action: crate::store::remote::Action,
    },
    /// Render local Markdown to JSON lines, one page and block list per file.
    Render {
        /// Print the publishable version 2 envelope. Images must be beneath the file's directory.
        #[arg(long)]
        body_v2: bool,
        /// Override the document language (defaults to en, or zh under zh/).
        #[arg(long)]
        lang: Option<String>,
        /// Maximum number of concurrent workers.
        #[arg(long, default_value = "8")]
        jobs: std::num::NonZeroUsize,
        #[arg(required = true)]
        files: Vec<PathBuf>,
    },

    /// Publish the book corpus to the content store (the git-driven incremental
    /// deploy). A running server notices it.
    Sync(SyncArgs),

    /// Inspect or atomically organize user-owned library directories.
    Dir(DirArgs),

    /// Promote legacy MP3-backed chapter audio to canonical content-addressed
    /// CAF blobs. Idempotent and safe to resume after interruption.
    AudioOptimize(AudioOptimizeArgs),

    /// Fill a new content store from an export of the PostgreSQL store of an
    /// earlier version. Verifies every value and every object before the store
    /// can be used, and stops on any difference.
    ImportStore(ImportStoreArgs),

    /// Write reading progress, settings and the library organization as JSON,
    /// for the way back to an earlier version.
    ExportReader(ExportReaderArgs),

    /// Check book content offline. Defaults to the v1 production checks.
    /// Use --body-v2 for the publication worker's report on text editions.
    /// Errors exit 2. Warnings exit 1 with --deny-warnings. Notices never fail.
    Check(CheckArgs),

    /// Enforce the production content policy for one book or an entire shelf.
    /// Renderer errors always fail; legacy warnings are allowed only up to the
    /// checked-in per-book/per-rule baseline, so debt can ratchet down without
    /// permitting new regressions. Includes read-aloud resource coverage.
    Gate(GateArgs),

    /// Enumerate the renderable charts (inline SVG + mermaid) in the corpus, with
    /// each chart's reader URL + DOM kind/index — the render targets the visual-QA
    /// loop (the `chart-review` skill) screenshots. Content authority only:
    /// liveview says what/where, the skill + Chrome MCP do the screenshotting.
    Targets(TargetsArgs),

    /// Serve ONE local corpus straight from the filesystem — no content store,
    /// no `sync`. The SAME reader + render engines as the deployed server,
    /// rendering each chapter on demand. For local preview and the visual-QA
    /// loop (`chart-review`), which needs a real reader URL without deploying.
    Preview(PreviewArgs),

    /// Inspect / manage the async audio-generation queue the in-server worker
    /// drains (sync enqueues; the worker synthesizes). Prints per-book progress
    /// by default; `--retry` re-queues failed tasks.
    Tasks(TasksArgs),

    /// List or revoke sign-in sessions. Reads the same
    /// `LIVEVIEW_AUTH_CONFIG_FILE` as the server and works while it runs.
    Sessions(SessionsArgs),

    /// Evaluate read-aloud playability: a dry-run of the speech registry over the
    /// corpus reporting, per non-prose resource (table / diagram / formula / code
    /// / figure) and per read-hostile inline span (URL / address / phone), what
    /// it will be SPOKEN as — narrated (stored) vs needs-narration vs SILENT.
    /// Offline, no model calls, no synth; shares the exact decision the runtime
    /// synth uses, and reads the book's `.narration/<lang>.json` sidecar.
    NarrateAudit(NarrateAuditArgs),

    /// Emit the to-generate narration work for a book + language: the unique
    /// non-prose resources NOT already in `.narration/<lang>.json`, deduped, as
    /// `{key, kind, lang, src}`. The SKILL's input — it fills each key's spoken
    /// text back into the sidecar. Prose never appears (zero tokens); re-running
    /// after the skill fills the sidecar yields an empty plan.
    NarratePlan(NarratePlanArgs),
}

/// Args for `liveview narrate-plan`. Point it at a book root (or its `<lang>/`
/// dir); `--lang` selects the language edition + sidecar.
#[derive(Args, Debug, Clone)]
pub struct NarratePlanArgs {
    /// Book root or directory to plan. Recurses for markdown.
    #[arg(default_value = ".")]
    pub paths: Vec<PathBuf>,

    /// Language edition to plan narration for (sidecar `.narration/<lang>.json`).
    #[arg(long, default_value = "zh")]
    pub lang: String,

    /// Output: `json` (array of {key,kind,lang,src} for the skill) or `human`.
    #[arg(long, value_enum, default_value = "json")]
    pub format: OutputFormat,
}

/// Args for `liveview narrate-audit`. Paths default to `.` (recurse for
/// `*.md` / `*.markdown`); a file argument is evaluated as-is.
#[derive(Args, Debug, Clone)]
pub struct NarrateAuditArgs {
    /// Files or directories to evaluate. Directories recurse for markdown.
    #[arg(default_value = ".")]
    pub paths: Vec<PathBuf>,

    /// Output format: `human` (grouped, file:blk) or `json` (a serde array of
    /// Diagnostic, for tooling / agents).
    #[arg(long, value_enum, default_value = "human")]
    pub format: OutputFormat,
}

/// Args for `liveview tasks`.
#[derive(Args, Debug, Clone)]
pub struct TasksArgs {
    #[command(flatten)]
    pub store: StoreArgs,

    /// Re-queue failed tasks (instead of printing status).
    #[arg(long)]
    pub retry: bool,

    /// Limit `--retry` to one book by slug.
    #[arg(long)]
    pub book: Option<String>,
}

/// Args for `liveview preview`. Resolves the corpus the same way `sync` /
/// `targets` do, then serves it from memory on a local port.
#[derive(Args, Debug, Clone)]
pub struct PreviewArgs {
    /// Corpus config (`liveview.toml`); auto-discovered from cwd when omitted.
    #[arg(short, long)]
    pub config: Option<PathBuf>,

    /// Bind port. Auto-picks from 4159 upward when omitted.
    #[arg(short, long)]
    pub port: Option<u16>,

    /// Bind host (default `127.0.0.1`).
    #[arg(long)]
    pub host: Option<String>,

    /// Open the browser once the server is up.
    #[arg(short, long)]
    pub open: bool,
}

/// Args for `liveview targets`. Resolves the corpus the same way `sync` does.
#[derive(Args, Debug, Clone)]
pub struct TargetsArgs {
    /// Limit to one book by slug (default: every book in the corpus).
    pub book: Option<String>,

    /// Corpus config (`liveview.toml`); auto-discovered from cwd when omitted.
    #[arg(long)]
    pub config: Option<PathBuf>,

    /// Reader origin to build each chart's `page_url` against.
    #[arg(long, default_value = "http://127.0.0.1:4160")]
    pub base_url: String,

    /// Output format: `json` (array of ChartTarget, for the skill) or `human`.
    #[arg(long, value_enum, default_value = "json")]
    pub format: OutputFormat,
}

/// Args for `liveview check`. Paths default to `.` (recurse the cwd for
/// `*.md` / `*.markdown`); a file argument is checked as-is.
#[derive(Args, Debug, Clone)]
pub struct CheckArgs {
    /// Files or directories to check. Directories recurse for markdown.
    #[arg(default_value = ".")]
    pub paths: Vec<PathBuf>,

    /// Output format: `human` (grouped, file:line:col) or `json` (a serde array
    /// of Diagnostic, for tooling / agents).
    #[arg(long, value_enum, default_value = "human")]
    pub format: OutputFormat,

    /// Short spelling of --format json.
    #[arg(long)]
    pub json: bool,

    /// Check v2 text in all books or only the named slugs. Repeat or separate with commas.
    #[arg(long, value_name = "SLUG", require_equals = true, num_args = 0..=1,
        default_missing_value = "*", value_delimiter = ',')]
    pub body_v2: Vec<String>,

    /// Render even previously clean v2 pages and leave the local cache untouched.
    #[arg(long, requires = "body_v2")]
    pub no_cache: bool,

    /// Treat warnings as failures (exit non-zero if any warning is found).
    #[arg(long)]
    pub deny_warnings: bool,
}

/// Args for `liveview gate`.
#[derive(Args, Debug, Clone)]
pub struct GateArgs {
    /// Book roots or shelf roots. Shelf roots are discovered by `book.toml`.
    #[arg(default_value = ".")]
    pub paths: Vec<PathBuf>,

    /// Checked-in warning budget generated by `--write-baseline`.
    #[arg(long, default_value = ".liveview-gate.json")]
    pub baseline: PathBuf,

    /// Named policy profile inside the baseline.
    #[arg(long, default_value = "production")]
    pub profile: String,

    /// Replace this profile with the current warning counts. Renderer errors
    /// can never be baselined and make this operation fail.
    #[arg(long)]
    pub write_baseline: bool,

    /// Output format for a gate evaluation.
    #[arg(long, value_enum, default_value = "human")]
    pub format: OutputFormat,
}

/// How `liveview check` prints its diagnostics.
#[derive(ValueEnum, Debug, Clone, Copy)]
pub enum OutputFormat {
    /// Human-readable, grouped by file.
    Human,
    /// A JSON array of `Diagnostic` (stable schema for tooling).
    Json,
}

/// Where the content store is.
#[derive(Args, Debug, Clone)]
pub struct StoreArgs {
    /// Directory of the content store: the database and the objects.
    #[arg(long = "store", env = "LIVEVIEW_STORE_DIR", value_name = "DIRECTORY")]
    pub dir: PathBuf,
}

/// Args for `liveview import-store`.
#[derive(Args, Debug, Clone)]
pub struct ImportStoreArgs {
    /// The export of the PostgreSQL database (see `docs/store-migration.md`).
    #[arg(value_name = "DIRECTORY")]
    pub export: PathBuf,

    /// The objects of the old store, one file per key. Defaults to `objects`
    /// in the export.
    #[arg(long, value_name = "DIRECTORY")]
    pub objects: Option<PathBuf>,

    /// The `/api/dag` answer of the old server. The import stops if the new
    /// store would answer anything else, except for the addresses of the lists
    /// of voices and contents.
    #[arg(long, value_name = "FILE")]
    pub dag: Option<PathBuf>,

    /// The books whose audio the server makes from the start: slugs, separated
    /// by commas or given with the option again. It is off for all others, which
    /// keep and play the audio they have. A reader can switch each book later.
    #[arg(long, value_name = "BOOK", value_delimiter = ',')]
    pub audio: Vec<String>,

    #[command(flatten)]
    pub store: StoreArgs,
}

/// Args for `liveview export-reader`.
#[derive(Args, Debug, Clone)]
pub struct ExportReaderArgs {
    /// The JSON file to write.
    pub file: PathBuf,

    #[command(flatten)]
    pub store: StoreArgs,
}

#[derive(ValueEnum, Debug, Clone, Copy)]
pub enum NewBookAudio {
    On,
    Off,
}

/// Args for `liveview sync`. Most fields read their env var when the flag is
/// omitted.
#[derive(Args, Debug, Clone)]
pub struct SyncArgs {
    /// Corpus config (same format as the server's). Auto-discovered if omitted.
    #[arg(short, long)]
    pub config: Option<PathBuf>,

    #[command(flatten)]
    pub store: StoreArgs,

    /// Optional fallback voice; a book's `[renditions.audio].voice` overrides it.
    #[arg(long, env = "LIVEVIEW_TTS_VOICE")]
    pub tts_voice: Option<String>,

    /// Name the narration voice of text chapters in the deploy root, so another
    /// voice moves it. Keep it as it was for an existing library: a change gives
    /// the same library another root. What audio is made is decided by the
    /// switch of each book, not here.
    #[arg(
        long,
        env = "LIVEVIEW_PREGEN_TEXT_AUDIO",
        action = clap::ArgAction::Set,
        default_value_t = false
    )]
    pub pregen_text_audio: bool,

    /// Also publish version 2 text for this book slug. Repeat for each book.
    /// Every sync declares the complete set. Omit a book to revert to version 1.
    #[arg(long, value_name = "SLUG")]
    pub body_v2: Vec<String>,

    /// Import finished <book>/text/<lang>/<chapter>.md.{json,mp3} pairs for
    /// --body-v2 books. Ordinary speech generation is independent.
    #[arg(long, requires = "body_v2")]
    pub narration_dir: Option<PathBuf>,

    /// Bump to force a full re-render (renderer upgrade).
    /// 2: CJK soft line breaks no longer render as spaces.
    #[arg(long, default_value_t = 2)]
    pub render_version: i32,

    /// Also check that every object exists, and write the lost ones again.
    /// Content that is right is skipped, so it is cheap and safe to run anytime.
    /// (A normal sync already re-applies chapter rows that differ from the
    /// corpus.) Audio whose marks count other segments than the text has, which
    /// puts the read-along highlight on the wrong paragraph, is made again; the
    /// old recording plays until then.
    #[arg(long, default_value_t = false)]
    pub repair: bool,

    /// Initial audio switch for newly added books without a generation declaration.
    /// Existing books keep their switch.
    #[arg(long, value_enum, default_value_t = NewBookAudio::On)]
    pub new_book_audio: NewBookAudio,

    /// Do not queue audio in this run. A server queues what is missing in the
    /// books whose audio is on when it starts and once a day. A voice that a book
    /// declares anew then holds only for audio that is made later.
    #[arg(long, default_value_t = false)]
    pub no_audio: bool,
}

/// Connection arguments for `liveview audio-optimize`. Source MP3 objects are
/// deliberately retained; the next successful `liveview sync` verifies the new
/// DAG and reclaims them through the ordinary orphan-asset GC.
#[derive(Args, Debug, Clone)]
pub struct AudioOptimizeArgs {
    #[command(flatten)]
    pub store: StoreArgs,
}

#[derive(Args, Debug, Clone)]
pub struct DirArgs {
    /// Server origin (reader and CLI use the same API).
    #[arg(long, env = "LIVEVIEW_SERVER")]
    pub server: String,
    /// Optional bearer credential for servers with access control.
    #[arg(long, env = "LIVEVIEW_ACCESS_TOKEN")]
    pub token: Option<String>,
    #[command(subcommand)]
    pub command: DirCommand,
}
#[derive(Subcommand, Debug, Clone)]
pub enum DirCommand {
    /// Print the complete directory snapshot, stable IDs and revision as JSON.
    Tree,
    /// Apply a JSON plan containing revision and operations; conflicts fail.
    Apply {
        plan: PathBuf,
        #[arg(long)]
        dry_run: bool,
    },
    /// Restore the organization before a change, requiring the current revision.
    Undo {
        revision: u64,
        #[arg(long)]
        expected_revision: u64,
    },
}

#[derive(Args, Debug, Clone)]
pub struct SessionsArgs {
    #[command(subcommand)]
    pub command: SessionsCommand,
}
#[derive(Subcommand, Debug, Clone)]
pub enum SessionsCommand {
    /// Print every usable session: id, kind, subject and times (Unix seconds).
    List,
    /// End one session, or all of them.
    #[command(group = clap::ArgGroup::new("which").required(true))]
    Revoke {
        #[arg(group = "which")]
        id: Option<String>,
        #[arg(long, group = "which")]
        all: bool,
    },
}
