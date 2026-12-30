//! `liveview sync`: publish the corpus, incrementally.
//!
//! A run walks the resolved corpus and compares each file with its chapter row,
//! which is what the server really serves. It renders the chapters that differ,
//! writes their objects, and then changes every row and the deploy root in one
//! batch. So readers see the previous library or the new one, and a run that
//! stops early changed nothing. Audio is not generated here: the run writes what
//! a voice says for each chapter, and queues the chapters of the books whose audio
//! is on for the worker in the server.
//!
//! The root names the whole corpus: it is the root of a Merkle DAG over all
//! content and catalog metadata.

mod documents;
mod recordings;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::config::{BookState, Layout, RenditionKind, Resolved};
use crate::content::narration::{NarrationStore, Sidecar};
use crate::content::renderer;
use crate::shared::FileType;
use crate::speech::{Generation, SpeechConfig};
use crate::store::bodies::Body;
use crate::store::content::BlobStore;
use crate::store::jobs::Voices;
use crate::store::migrate::script_of;
use crate::store::model::ChapterState;
use crate::store::packs::{Page, Pages};
use crate::store::publish::{BookRow, Changes, ChapterKey, ChapterRow, Lease, Target};
use crate::store::scripts;
use crate::store::speech::Policies;
use crate::store::sqlite::{ServerState, SqliteStore};
use crate::sync::merkle::{Build, Dag, Node};

/// Separator inside a leaf `path`.
pub(crate) const SEP: char = '\u{1f}';

/// How long an object without references survives after its last registration.
/// Far longer than the time between writing an object and the row that names it.
const GC_GRACE: Duration = Duration::from_secs(30 * 60);

/// How often a run decides again because a narration setting changed meanwhile.
const ATTEMPTS: usize = 5;

/// Settings of a sync run.
pub struct SyncCfg {
    /// The store directory.
    pub store: PathBuf,
    pub narration_dir: Option<PathBuf>,
    pub body_v2: HashSet<String>,
    pub tts_voice: Option<String>,
    /// Name the voice of the TEXT read-aloud in the deploy root too, not only the
    /// one of audiobooks. It has no other effect: the audio switch of a book
    /// decides what is made. A deployment keeps the value it has, because another
    /// one moves the root.
    pub text_audio: bool,
    /// Bumped when the renderer changes, to force a full re-render.
    pub render_version: i32,
    /// Also check that the objects of every chapter exist, and that baked marks
    /// fit the current text. Rows are compared on every sync. See `SyncArgs`.
    pub repair: bool,
    /// Fallback switch on insert when the book declares no generation policy.
    pub new_book_audio: bool,
    /// Queue no audio in this run. The server looks for missing audio when it
    /// starts and once a day.
    pub no_audio: bool,
}

#[derive(Debug, Default)]
pub struct SyncReport {
    pub books: usize,
    pub put: usize,
    pub rendered: usize,
    /// Chapters queued for the worker in the server.
    pub enqueued: usize,
    /// `--repair` only: chapters that were looked at and are still right.
    pub skipped: usize,
    /// `--repair` only: chapters whose marks do not match their text (another
    /// count). They are made again if the audio of the book is on.
    pub stale_audio: usize,
    /// Chapters whose audio or marks object no longer exists. The chapter has no
    /// audio then.
    pub dangling_audio: usize,
    pub deleted: usize,
    pub orphans_gc: usize,
    /// Content-check diagnostics found this run (warn-only — never blocks the
    /// deploy; logged so a broken book shows up without failing the sync).
    pub check_warnings: usize,
    pub root: String,
}

/// One file of an edition.
struct SourceFile {
    rel: String,
    path: PathBuf,
    file_type: FileType,
    /// blake3 of the source bytes.
    content_hash: String,
    /// The narration script of a markdown file that says something.
    script: Option<String>,
}

#[derive(Default)]
struct Artwork {
    cover: Option<String>,
    backdrop: Option<String>,
    card_backdrop: Option<String>,
}

/// The corpus as read from disk. It stays the same while a run decides again.
#[derive(Default)]
struct Corpus {
    documents: documents::Publication,
    unreadable_images: BTreeMap<String, Vec<String>>,
    /// By (book, rendition, language), path-ordered.
    files: HashMap<(String, String, String), Vec<SourceFile>>,
    /// By book.
    artwork: HashMap<String, Artwork>,
    /// The (book, language) whose narration could not be read. Their unchanged
    /// chapters keep the script they have: a broken file must not make all of
    /// their audio again without the tables and diagrams.
    unread: HashSet<(String, String)>,
    text_tree: Option<String>,
    audio_tree: Option<String>,
    check_warnings: usize,
}

/// A chapter or an asset that the library should have.
struct Leaf<'a> {
    book: &'a str,
    rendition: &'static str,
    lang: &'a str,
    file: &'a SourceFile,
    /// The transform and its version, so a renderer or voice change moves the
    /// root although the source is the same.
    kind: String,
}

impl Leaf<'_> {
    fn path(&self) -> String {
        leaf_path(self.book, self.rendition, self.lang, &self.file.rel)
    }

    fn key(&self) -> ChapterKey {
        (
            self.book.to_owned(),
            self.rendition.to_owned(),
            self.lang.to_owned(),
            self.file.rel.clone(),
        )
    }

    /// Rendered as text, also as the script of an audiobook.
    fn is_rendered(&self) -> bool {
        is_text(&self.file.file_type)
    }

    /// The source, if it is still the file that was scanned.
    fn read(&self) -> Result<Vec<u8>, String> {
        let bytes = read(&self.file.path)?;
        if blake3::hash(&bytes).to_hex().as_str() != self.file.content_hash {
            let path = self.file.path.display();
            return Err(format!("{path} changed during the sync; run it again"));
        }
        Ok(bytes)
    }

    fn read_text(&self) -> Result<String, String> {
        String::from_utf8(self.read()?)
            .map_err(|error| format!("read {}: {error}", self.file.path.display()))
    }
}

fn read(path: &Path) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|error| format!("read {}: {error}", path.display()))
}

fn mime(path: &Path) -> String {
    mime_guess::from_path(path)
        .first_or_octet_stream()
        .to_string()
}

pub(crate) fn leaf_path(slug: &str, rendition: &str, lang: &str, rel: &str) -> String {
    format!("{slug}{SEP}{rendition}{SEP}{lang}{SEP}{rel}")
}

fn is_text(ft: &FileType) -> bool {
    matches!(
        ft,
        FileType::Markdown
            | FileType::Html
            | FileType::Csv
            | FileType::Json
            | FileType::Excalidraw
            | FileType::Latex
            | FileType::Typst
            // A standalone `*.interactive-view.json` is a text document the client
            // renders (like json/html); it must be stored as rendered text, not a
            // binary blob, or `/api/file` serves empty content.
            | FileType::InteractiveView
    )
}

/// Hash the catalog-facing state that lives outside chapter leaves.
///
/// Native clients cache `/api/books` and `/api/tree` under the deploy root. If
/// this metadata is omitted from the DAG, changing artwork, labels, editions,
/// or layout leaves the root unchanged and a correct client can keep serving a
/// stale catalog forever. The marker built from this hash is structural (an
/// empty tree), so it invalidates manifests without pretending metadata is a
/// chapter that needs to be applied or deleted.
fn catalog_hash(
    book: &BookState,
    cover_hash: Option<&str>,
    backdrop_hash: Option<&str>,
    card_backdrop_hash: Option<&str>,
) -> String {
    fn field(hasher: &mut blake3::Hasher, value: &str) {
        hasher.update(&(value.len() as u64).to_le_bytes());
        hasher.update(value.as_bytes());
    }

    fn optional(hasher: &mut blake3::Hasher, value: Option<&str>) {
        match value {
            Some(value) => {
                hasher.update(b"some\0");
                field(hasher, value);
            }
            None => {
                hasher.update(b"none\0");
            }
        };
    }

    fn layout(hasher: &mut blake3::Hasher, value: &Layout) {
        hasher.update(b"layout\0");
        for entry in &value.order {
            field(hasher, entry);
        }
        let mut children: Vec<_> = value.subtree.iter().collect();
        children.sort_by(|a, b| a.0.cmp(b.0));
        for (name, child) in children {
            field(hasher, name);
            layout(hasher, child);
        }
    }

    let mut hasher = blake3::Hasher::new();
    // v4 removes the old build-time taxonomy from catalog identity. Discovery
    // metadata is now derived entirely from the author-owned tags hashed below.
    hasher.update(b"liveview-book-catalog-v4\0");
    field(&mut hasher, &book.slug);
    field(&mut hasher, &book.label);
    optional(&mut hasher, book.description.as_deref());
    for tag in &book.tags {
        field(&mut hasher, tag);
    }
    optional(&mut hasher, book.collection.as_deref());
    optional(&mut hasher, book.author.as_deref());
    optional(&mut hasher, cover_hash);
    optional(&mut hasher, backdrop_hash);
    optional(&mut hasher, card_backdrop_hash);
    field(&mut hasher, book.default_rendition.as_str());
    if book.speech != Default::default() {
        field(
            &mut hasher,
            &serde_json::to_string(&book.speech).expect("speech config"),
        );
    }
    for rendition in &book.renditions {
        field(&mut hasher, rendition.kind.as_str());
        field(&mut hasher, &rendition.label);
        field(&mut hasher, &rendition.default_lang);
        optional(&mut hasher, rendition.voice.as_deref());
        if rendition.speech != crate::speech::SpeechConfig::default() {
            field(
                &mut hasher,
                &serde_json::to_string(&rendition.speech).expect("speech config"),
            );
        }
        field(
            &mut hasher,
            if rendition.manifest {
                "manifest"
            } else {
                "implicit"
            },
        );
        match &rendition.layout {
            Some(value) => layout(&mut hasher, value),
            None => {
                hasher.update(b"no-layout\0");
            }
        };
        for edition in &rendition.editions {
            field(&mut hasher, &edition.lang);
            field(&mut hasher, &edition.label);
        }
    }
    hasher.finalize().to_hex().to_string()
}

fn catalog_marker(hash: String) -> Build {
    // The digest is a child name because tree names are identity-bearing. The
    // empty subtree contributes no leaves, so nothing is applied for it.
    Build::Tree(vec![(hash, Build::Tree(Vec::new()))])
}

/// Publish the corpus. Returns the counts applied.
pub async fn run(resolved: &Resolved, cfg: &SyncCfg) -> Result<SyncReport, String> {
    let store = SqliteStore::open(&cfg.store).await?;
    let lease = store.lease().await?;
    let result = publish(&store, &lease, resolved, cfg).await;
    // The lease ends by itself, so a failure here only delays the next run.
    if let Err(error) = store.release(lease).await {
        tracing::warn!(%error, "publish lease was not released");
    }
    result
}

async fn publish(
    store: &SqliteStore,
    lease: &Lease,
    resolved: &Resolved,
    cfg: &SyncCfg,
) -> Result<SyncReport, String> {
    // An interrupted collection may have condemned what this run writes again.
    // If it cannot be finished, only a run that needs such an object fails.
    let mut orphans = store
        .finish_garbage(lease)
        .await
        .unwrap_or_else(|error| cleanup_failed(&error));
    let mut corpus = scan(store, resolved, &cfg.body_v2).await?;
    corpus.documents = documents::prepare(store, resolved, cfg, &corpus).await?;
    for (book, errors) in std::mem::take(&mut corpus.unreadable_images) {
        corpus
            .documents
            .failures
            .entry(book)
            .or_default()
            .extend(errors);
    }
    // V1 warns on a missing illustration. A V2 diagnostic must not prevent
    // unrelated books publishing, nor let half a book reach the reader.
    if !cfg.body_v2.is_empty() {
        recordings::import(store, cfg.narration_dir.as_deref(), &mut corpus).await;
    }
    let failed = &corpus.documents.failures;
    let selected;
    let mut diagnostic = None;
    let active = if failed.is_empty() {
        resolved
    } else {
        let errors = failed
            .values()
            .flatten()
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
        if failed.len() == resolved.books.len() {
            return Err(errors);
        }
        diagnostic = Some(errors);
        let previous: Vec<(String, String)> = store
            .db()
            .rows(crate::store::db::statement("published_subtrees"))
            .await?;
        corpus.documents.retained = previous
            .into_iter()
            .filter(|(slug, _)| failed.contains_key(slug))
            .collect();
        selected = Resolved {
            host: resolved.host.clone(),
            books: resolved
                .books
                .iter()
                .filter(|b| !failed.contains_key(&b.slug))
                .cloned()
                .collect(),
        };
        &selected
    };
    trees(store, resolved, active, &mut corpus).await?;
    if corpus.check_warnings > 0 {
        tracing::warn!(
            "content check: {} diagnostic(s) across the corpus \
             (warn-only — deploy continues; run `liveview check <dir>` for details)",
            corpus.check_warnings
        );
    }
    let mut written = HashMap::new();
    for _ in 0..ATTEMPTS {
        let seen = store.state().await?;
        let policies = store.policies().await?;
        let voices = store.voices().await?;
        let run = Run {
            store,
            resolved: active,
            cfg,
            corpus: &corpus,
        };
        let (changes, target, mut report) = run
            .decide(&seen, (&policies, &voices), &mut written)
            .await?;
        if store.publish(lease, &seen, &changes, &target).await? {
            let configured: HashSet<&str> = changes
                .policies
                .iter()
                .map(|(book, _, _)| book.as_str())
                .collect();
            // The library is published, whatever becomes of the cleanup.
            for book in configured {
                if let Err(error) = store.prune_variants(Some(book), None).await {
                    cleanup_failed(&error);
                }
            }
            if !cfg.no_audio {
                let missing = store.queue_missing(None).await.unwrap_or_else(|error| {
                    tracing::warn!(%error, "audio was not queued; the server does it later");
                    0
                });
                report.enqueued =
                    changes.revoiced.len() + usize::try_from(missing).unwrap_or(usize::MAX);
            }
            orphans += store
                .collect_garbage(lease, GC_GRACE)
                .await
                .unwrap_or_else(|error| cleanup_failed(&error));
            if let Err(error) = store.sweep_scripts().await {
                cleanup_failed(&error);
            }
            report.orphans_gc = orphans;
            if let Some(errors) = diagnostic {
                return Err(format!(
                    "Other books published. Skipped {}:\n{errors}",
                    corpus
                        .documents
                        .failures
                        .keys()
                        .cloned()
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
            return Ok(report);
        }
        if !store.holds(lease).await? {
            return Err("another publish took over; nothing was changed".into());
        }
    }
    Err("the store kept changing during the sync; nothing was changed".into())
}

/// Say that a cleanup is left to a later run. Nothing was collected.
fn cleanup_failed(error: &str) -> usize {
    tracing::warn!(%error, "cleanup failed; the library is not affected, and the next sync tries again");
    0
}

/// Read the corpus, and store what does not depend on any setting.
async fn scan(
    store: &SqliteStore,
    resolved: &Resolved,
    selected: &HashSet<String>,
) -> Result<Corpus, String> {
    let mut corpus = Corpus::default();
    let narration = narration(resolved, &mut corpus);
    for book in &resolved.books {
        let mut artwork = Artwork::default();
        if let Some(path) = &book.cover {
            artwork.cover = Some(store.put_blob(read(path)?, &mime(path)).await?);
        }
        if let Some(path) = &book.backdrop {
            let bytes = read(path)?;
            let card = crate::artwork::card_backdrop(&bytes)
                .map_err(|e| format!("derive card backdrop {}: {e}", path.display()))?;
            artwork.backdrop = Some(store.put_blob(bytes, &mime(path)).await?);
            artwork.card_backdrop = Some(store.put_blob(card, "image/jpeg").await?);
        }
        corpus.artwork.insert(book.slug.clone(), artwork);
        for rendition in &book.renditions {
            let kind = rendition.kind.as_str();
            for edition in &rendition.editions {
                let mut files = Vec::new();
                walk(&edition.source, &edition.source, edition, &mut files)?;
                files.sort_by(|a, b| a.0.cmp(&b.0));
                let mut sources = Vec::with_capacity(files.len());
                for (rel, path) in files {
                    let file_type = FileType::from_path(&rel);
                    let bytes = match read(&path) {
                        Ok(bytes) => bytes,
                        Err(error)
                            if file_type == FileType::Image
                                && kind == "text"
                                && selected.contains(&book.slug) =>
                        {
                            // Still render references to locate each use in the Markdown.
                            corpus
                                .unreadable_images
                                .entry(book.slug.clone())
                                .or_default()
                                .push(error);
                            // An impossible hash also invalidates a previously empty image.
                            sources.push(SourceFile {
                                rel,
                                path,
                                file_type,
                                content_hash: String::new(),
                                script: None,
                            });
                            continue;
                        }
                        Err(error) => return Err(error),
                    };
                    let mut script = None;
                    // Warn-only structural check. It never blocks a deploy.
                    if let Ok(text) = std::str::from_utf8(&bytes) {
                        let dir = path.parent().unwrap_or_else(|| Path::new("."));
                        for d in crate::check::check_source(&rel, text, dir, file_type.clone()) {
                            tracing::warn!(
                                rule = %d.rule,
                                "check {}/{kind}/{} {}:{}:{}: {}",
                                book.slug, edition.lang, d.file, d.line, d.col, d.message
                            );
                            corpus.check_warnings += 1;
                        }
                        if file_type == FileType::Markdown
                            && let Some(made) = script_of(kind, &edition.lang, text, &narration)
                        {
                            script = Some(scripts::write(store.scripts(), made).await?);
                        }
                    }
                    sources.push(SourceFile {
                        content_hash: blake3::hash(&bytes).to_hex().to_string(),
                        rel,
                        path,
                        file_type,
                        script,
                    });
                }
                corpus.files.insert(
                    (book.slug.clone(), kind.to_owned(), edition.lang.clone()),
                    sources,
                );
            }
        }
    }
    Ok(corpus)
}

async fn trees(
    store: &SqliteStore,
    resolved: &Resolved,
    active: &Resolved,
    corpus: &mut Corpus,
) -> Result<(), String> {
    use crate::store::content::ContentStore;
    for (kind, tree) in [
        (RenditionKind::Text, &mut corpus.text_tree),
        (RenditionKind::Audio, &mut corpus.audio_tree),
    ] {
        let mut forest = crate::content::tree::build_virtual_tree(&active.books, kind);
        let retained = &corpus.documents.retained;
        if !retained.is_empty() {
            let old = store
                .get_site_tree(kind.as_str())
                .await?
                .unwrap_or_else(|| "[]".into());
            let previous: Vec<crate::shared::TreeNode> =
                serde_json::from_str(&old).map_err(|e| e.to_string())?;
            forest.extend(
                previous
                    .into_iter()
                    .filter(|node| retained.contains_key(&node.path)),
            );
            let order: HashMap<_, _> = resolved
                .books
                .iter()
                .enumerate()
                .map(|(i, b)| (&b.slug, i))
                .collect();
            forest.sort_by_key(|node| order[&node.path]);
        }
        let json = serde_json::to_string(&forest).map_err(|e| format!("encode tree: {e}"))?;
        *tree = Some(store.put_tree(&json).await?);
    }
    Ok(())
}

/// The spoken texts of tables, diagrams, formulas and code. A sidecar of a book
/// (`<book_root>/.narration/<lang>.json`, a skill's output) has them by content,
/// so what one book says of a table holds for the same table in another.
fn narration(resolved: &Resolved, corpus: &mut Corpus) -> NarrationStore {
    let mut entries = Vec::new();
    for book in &resolved.books {
        let text = book.renditions.iter();
        for rendition in text.filter(|rendition| rendition.kind == RenditionKind::Text) {
            for edition in &rendition.editions {
                let Some(root) = edition.source.parent() else {
                    continue;
                };
                match Sidecar::load(root, &edition.lang) {
                    Ok(sidecar) => entries.extend(
                        sidecar
                            .entries
                            .into_iter()
                            .map(|(key, entry)| (key, entry.text)),
                    ),
                    Err(e) => {
                        tracing::warn!("narration sidecar {}/{}: {e}", book.slug, edition.lang);
                        let unread = (book.slug.clone(), edition.lang.clone());
                        corpus.unread.insert(unread);
                    }
                }
            }
        }
    }
    NarrationStore::from_pairs(entries)
}

fn declared_voice<'b>(book: &'b BookState, own: Option<&'b String>) -> Option<&'b String> {
    own.or_else(|| {
        let audio = |r: &&crate::config::RenditionState| r.kind == RenditionKind::Audio;
        book.renditions.iter().find(audio)?.voice.as_ref()
    })
}

struct Run<'a> {
    store: &'a SqliteStore,
    resolved: &'a Resolved,
    cfg: &'a SyncCfg,
    corpus: &'a Corpus,
}

impl<'a> Run<'a> {
    /// Decide what to change, and write the objects of the changed chapters.
    /// `written` keeps their rows for the case that the run decides again.
    async fn decide(
        &self,
        seen: &ServerState,
        before: (&Policies, &Voices),
        written: &mut HashMap<String, ChapterRow>,
    ) -> Result<(Changes, Target, SyncReport), String> {
        let mut report = SyncReport {
            books: self.resolved.books.len(),
            rendered: self.corpus.documents.rendered,
            check_warnings: self.corpus.check_warnings,
            ..Default::default()
        };
        let mut changes = Changes::default();
        let policies = self
            .declare_policies(before.0.clone(), &mut changes)
            .await?;
        if !self.cfg.no_audio {
            let mut voices = self.declared_voices();
            for (key, voice) in before.1 {
                if self.corpus.documents.retained.contains_key(&key.0) {
                    voices.insert(key.clone(), voice.clone());
                }
            }
            let after = (&policies, &voices);
            changes.revoiced = self.store.revoice((None, None), before, after).await?;
        }
        let (leaves, dag) = self.catalog(&policies, &mut changes);
        self.drop_catalog(&mut changes).await?;

        let rows: HashMap<String, ChapterState> = self
            .store
            .chapter_states()
            .await?
            .into_iter()
            .map(|row| {
                let path = leaf_path(&row.book_slug, &row.rendition, &row.lang, &row.rel_path);
                (path, row)
            })
            .collect();
        for (path, leaf) in &leaves {
            if self.is_current(leaf, rows.get(path)).await? {
                report.skipped += usize::from(self.cfg.repair);
                self.check_script(leaf, &rows[path], &mut changes);
                continue;
            }
            if !written.contains_key(path) {
                written.insert(path.clone(), self.write(leaf).await?);
            }
            changes.chapters.push(written[path].clone());
            report.put += 1;
        }
        for (path, row) in &rows {
            if !leaves.contains_key(path)
                && !self.corpus.documents.retained.contains_key(&row.book_slug)
            {
                changes.drop_chapters.push((
                    row.book_slug.clone(),
                    row.rendition.clone(),
                    row.lang.clone(),
                    row.rel_path.clone(),
                ));
            }
        }
        self.corpus.documents.apply(&leaves, &mut changes);
        report.deleted = changes.drop_chapters.len();
        if seen.root_hash.as_ref() == Some(&dag.root)
            && !(changes.chapters.is_empty() && changes.drop_chapters.is_empty())
        {
            tracing::warn!(
                changed = changes.chapters.len(),
                extra = changes.drop_chapters.len(),
                "chapter rows differ from the deployed root; reconciling"
            );
        }
        self.check_audio(&leaves, &rows, &mut changes, &mut report)
            .await?;
        self.pack(&leaves, &rows, &mut changes).await?;
        report.root.clone_from(&dag.root);
        let target = Target {
            root: dag.root,
            text_tree: self.corpus.text_tree.clone(),
            audio_tree: self.corpus.audio_tree.clone(),
        };
        Ok((changes, target, report))
    }

    /// Pack the books that have another text than before, or another language
    /// whose narration scripts stand in for missing ones, and those without a
    /// pack. The others keep the pack they have.
    async fn pack(
        &self,
        leaves: &BTreeMap<String, Leaf<'_>>,
        rows: &HashMap<String, ChapterState>,
        changes: &mut Changes,
    ) -> Result<(), String> {
        let texts: HashMap<ChapterKey, &ChapterRow> = changes
            .chapters
            .iter()
            .map(|row| {
                let ChapterRow {
                    book_slug: book,
                    rendition,
                    lang,
                    rel_path: path,
                    ..
                } = row;
                (
                    (book.clone(), rendition.clone(), lang.clone(), path.clone()),
                    row,
                )
            })
            .collect();
        let gone = changes.drop_chapters.iter().map(|(book, ..)| book);
        let changed: HashSet<&String> = texts.keys().map(|(book, ..)| book).chain(gone).collect();
        let mut packs = self.store.packs().await?;
        let before: HashSet<_> = self.store.default_langs().await?.into_iter().collect();
        let mut books: BTreeMap<&str, Pages> = BTreeMap::new();
        for book in &self.resolved.books {
            let lost = match packs.get(&book.slug) {
                Some(hash) => self.cfg.repair && self.lacks([&Some(hash.clone()), &None]).await?,
                None => true,
            };
            let langs = book.renditions.iter();
            let langs = langs.map(|r| (r.kind.as_str().to_owned(), r.default_lang.clone()));
            let same_langs = langs.clone().all(|(kind, lang)| {
                let named = (book.slug.clone(), kind, lang);
                before.contains(&named)
            });
            if lost || !same_langs || changed.contains(&book.slug) {
                packs.remove(&book.slug);
                let pages = Pages {
                    default_langs: langs.collect(),
                    ..Default::default()
                };
                books.insert(&book.slug, pages);
            }
        }
        for (path, leaf) in leaves {
            let Some(pages) = books.get_mut(leaf.book) else {
                continue;
            };
            let row = rows.get(path);
            let same = row.filter(|row| row.content_hash == leaf.file.content_hash);
            let body = match texts.get(&leaf.key()) {
                Some(text) => (&text.body_hash, text.render_version),
                None => match row {
                    Some(row) => (&row.body_hash, row.render_version),
                    None => continue,
                },
            };
            if let (Some(body_hash), render_version) = body {
                let page = Page {
                    content_hash: leaf.file.content_hash.clone(),
                    render_version,
                    body_hash: body_hash.clone(),
                    marks_hash: same.and_then(|row| row.marks_hash.clone()),
                };
                pages.add(leaf.rendition, leaf.lang, &leaf.file.rel, page);
            }
        }
        let books = books
            .into_iter()
            .map(|(book, pages)| (book.to_owned(), pages));
        packs.extend(self.store.put_packs(books.collect()).await?);
        for book in &mut changes.books {
            book.pack_hash = packs.remove(&book.slug);
        }
        Ok(())
    }

    /// The voice of a rendition that names none is the audiobook's, then the
    /// server's: the same choice as the server makes on demand.
    fn voice(&self, book: &BookState, own: Option<&String>) -> Option<String> {
        declared_voice(book, own)
            .or(self.cfg.tts_voice.as_ref())
            .cloned()
    }

    /// What [`SqliteStore::voices`] answers after this publish.
    fn declared_voices(&self) -> Voices {
        let books = self.resolved.books.iter();
        books
            .flat_map(|book| {
                book.renditions.iter().map(|rendition| {
                    (
                        (book.slug.clone(), rendition.kind.as_str().to_owned()),
                        declared_voice(book, rendition.voice.as_ref()).cloned(),
                    )
                })
            })
            .collect()
    }

    /// A declared policy is author-owned. Without one, the policy that readers
    /// set on the server stays.
    async fn declare_policies(
        &self,
        mut policies: Policies,
        changes: &mut Changes,
    ) -> Result<Policies, String> {
        let mut voices = HashMap::new();
        for book in &self.resolved.books {
            let mut declare = |rendition: &str, config: &SpeechConfig| {
                // `generation` only decides the switch of a new book.
                let config = &config.without_generation();
                if *config == SpeechConfig::default()
                    || policies.get(&book.slug, rendition) == *config
                {
                    return Ok(());
                }
                config.validate()?;
                let text = serde_json::to_string(config).map_err(|e| e.to_string())?;
                policies.set(&book.slug, rendition, config.clone());
                changes
                    .policies
                    .push((book.slug.clone(), rendition.to_owned(), text));
                Ok::<_, String>(())
            };
            declare("", &book.speech)?;
            for rendition in &book.renditions {
                let kind = rendition.kind.as_str();
                declare(kind, &rendition.speech)?;
                voices.insert(
                    (book.slug.clone(), kind.to_owned()),
                    self.voice(book, rendition.voice.as_ref()),
                );
            }
        }
        let configured: HashSet<&String> = changes.policies.iter().map(|(b, _, _)| b).collect();
        let mut unwanted = Vec::new();
        for book in configured {
            unwanted.extend(
                self.store
                    .unwanted_variants(Some(book), None, &policies, &voices)
                    .await?,
            );
        }
        changes.drop_variants = unwanted;
        Ok(policies)
    }

    /// The rows of books, renditions and editions, every leaf by its path, and
    /// the DAG over all of it.
    fn catalog(
        &self,
        policies: &Policies,
        changes: &mut Changes,
    ) -> (BTreeMap<String, Leaf<'a>>, Dag) {
        let (corpus, resolved, cfg) = (self.corpus, self.resolved, self.cfg);
        let mut leaves = BTreeMap::new();
        let mut book_nodes = Vec::new();
        for book in &resolved.books {
            let mut rendition_nodes = Vec::new();
            for (ord, rendition) in book.renditions.iter().enumerate() {
                let kind = rendition.kind.as_str();
                changes.renditions.push((
                    book.slug.clone(),
                    kind.to_owned(),
                    rendition.label.clone(),
                    rendition.default_lang.clone(),
                    rendition.voice.clone(),
                    rendition.manifest,
                    ord as i32,
                ));
                let policy = policies.of(&book.slug, kind);
                let fallback = self.voice(book, rendition.voice.as_ref());
                let mut edition_nodes = Vec::new();
                for (ord, edition) in rendition.editions.iter().enumerate() {
                    changes.editions.push((
                        book.slug.clone(),
                        kind.to_owned(),
                        edition.lang.clone(),
                        edition.label.clone(),
                        ord as i32,
                    ));
                    let key = (book.slug.clone(), kind.to_owned(), edition.lang.clone());
                    let mut leaf_nodes = Vec::new();
                    for file in corpus.files.get(&key).into_iter().flatten() {
                        let voice =
                            || policy.resolve(&edition.lang, &file.rel, fallback.as_deref());
                        let (version, encoding) =
                            (cfg.render_version, crate::AUDIO_ENCODING_VERSION);
                        let is_book = rendition.kind == RenditionKind::Audio
                            && file.rel.ends_with(".spoken.md");
                        let read_aloud = cfg.text_audio
                            && rendition.kind == RenditionKind::Text
                            && file.file_type == FileType::Markdown;
                        let mut leaf_kind = if is_book {
                            format!("audio:{version}:{}:{encoding}", voice())
                        } else if read_aloud {
                            format!("text:{version}:tts:{}:{encoding}", voice())
                        } else if is_text(&file.file_type) {
                            format!("text:{version}")
                        } else {
                            "asset".to_owned()
                        };
                        if let Some(resources) = corpus.documents.after.get(&leaf_path(
                            &book.slug,
                            kind,
                            &edition.lang,
                            &file.rel,
                        )) {
                            leaf_kind.push(':');
                            leaf_kind.push_str(&resources["body"]);
                            for (name, hash) in resources {
                                if name.starts_with("recording:") {
                                    leaf_kind.push(':');
                                    leaf_kind.push_str(hash);
                                }
                            }
                        }
                        let leaf = Leaf {
                            book: &book.slug,
                            rendition: kind,
                            lang: &edition.lang,
                            file,
                            kind: leaf_kind,
                        };
                        leaf_nodes.push((
                            file.rel.clone(),
                            Build::Leaf {
                                path: leaf.path(),
                                kind: leaf.kind.clone(),
                                content_hash: file.content_hash.clone(),
                            },
                        ));
                        leaves.insert(leaf.path(), leaf);
                    }
                    edition_nodes.push((edition.lang.clone(), Build::Tree(leaf_nodes)));
                }
                rendition_nodes.push((kind.to_owned(), Build::Tree(edition_nodes)));
            }
            let artwork = &corpus.artwork[&book.slug];
            rendition_nodes.push((
                "@catalog".to_owned(),
                catalog_marker(catalog_hash(
                    book,
                    artwork.cover.as_deref(),
                    artwork.backdrop.as_deref(),
                    artwork.card_backdrop.as_deref(),
                )),
            ));
            book_nodes.push((book.slug.clone(), Build::Tree(rendition_nodes)));
        }
        book_nodes.extend(
            corpus
                .documents
                .retained
                .iter()
                .map(|(book, hash)| (book.clone(), Build::Published(hash.clone()))),
        );
        let dag = Dag::build(Build::Tree(book_nodes));
        let subtrees: HashMap<&String, &String> = match dag.nodes.get(&dag.root) {
            Some(Node::Tree(children)) => {
                children.iter().map(|(name, hash)| (name, hash)).collect()
            }
            _ => HashMap::new(),
        };
        for book in &resolved.books {
            let artwork = &corpus.artwork[&book.slug];
            changes.books.push(BookRow {
                slug: book.slug.clone(),
                label: book.label.clone(),
                description: book.description.clone(),
                tags: book.tags.clone(),
                collection: book.collection.clone(),
                author: book.author.clone(),
                cover_hash: artwork.cover.clone(),
                backdrop_hash: artwork.backdrop.clone(),
                card_backdrop_hash: artwork.card_backdrop.clone(),
                default_rendition: book.default_rendition.as_str().to_owned(),
                subtree_hash: subtrees[&book.slug].clone(),
                pack_hash: None,
                audio_on: match book.speech.options.generation {
                    Some(Generation::All) => true,
                    Some(Generation::OnDemand) => false,
                    None => cfg.new_book_audio,
                },
            });
        }
        (leaves, dag)
    }

    /// The books, renditions and editions that the corpus no longer has.
    async fn drop_catalog(&self, changes: &mut Changes) -> Result<(), String> {
        let books: HashSet<_> = changes.books.iter().map(|row| &row.slug).collect();
        let renditions: HashSet<_> = changes.renditions.iter().map(|r| (&r.0, &r.1)).collect();
        let editions: HashSet<_> = changes
            .editions
            .iter()
            .map(|r| (&r.0, &r.1, &r.2))
            .collect();
        let retained = &self.corpus.documents.retained;
        let mut drop_books = self.store.book_keys().await?;
        drop_books.retain(|slug| !retained.contains_key(slug) && !books.contains(slug));
        let mut drop_renditions = self.store.rendition_keys().await?;
        drop_renditions.retain(|(book, kind)| {
            !retained.contains_key(book) && !renditions.contains(&(book, kind))
        });
        let mut drop_editions = self.store.edition_keys().await?;
        drop_editions.retain(|(book, kind, lang)| {
            !retained.contains_key(book) && !editions.contains(&(book, kind, lang))
        });
        changes.drop_books = drop_books;
        changes.drop_renditions = drop_renditions;
        changes.drop_editions = drop_editions;
        Ok(())
    }

    async fn is_current(
        &self,
        leaf: &Leaf<'_>,
        row: Option<&ChapterState>,
    ) -> Result<bool, String> {
        let Some(row) = row else { return Ok(false) };
        if !row_current(
            Some(row),
            &leaf.file.content_hash,
            leaf.is_rendered(),
            self.cfg.render_version,
        ) {
            return Ok(false);
        }
        Ok(!self.cfg.repair || !self.lacks([&row.body_hash, &row.asset_hash]).await?)
    }

    /// Whether the file of an object is lost.
    async fn lacks(&self, hashes: [&Option<String>; 2]) -> Result<bool, String> {
        for hash in hashes.into_iter().flatten() {
            if self.store.files().size(hash).await?.is_none() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Render a chapter, or take an asset as it is, and store the object.
    async fn write(&self, leaf: &Leaf<'_>) -> Result<ChapterRow, String> {
        let mut row = ChapterRow {
            book_slug: leaf.book.to_owned(),
            rendition: leaf.rendition.to_owned(),
            lang: leaf.lang.to_owned(),
            rel_path: leaf.file.rel.clone(),
            file_type: leaf.file.file_type.as_wire().to_string(),
            content_hash: leaf.file.content_hash.clone(),
            render_version: self.cfg.render_version,
            body_hash: None,
            html_bytes: None,
            asset_hash: None,
            speech_hash: leaf.file.script.clone(),
        };
        if leaf.is_rendered() {
            let source = leaf.read_text()?;
            let html = renderer::render_file(&source, &leaf.file.file_type);
            row.html_bytes = Some(html.len() as i64);
            let body = Body::new(Some(html), Some(source));
            row.body_hash = Some(self.store.put_body(&body).await?);
        } else {
            let mime = mime(Path::new(&leaf.file.rel));
            row.asset_hash = Some(self.store.put_blob(leaf.read()?, &mime).await?);
        }
        Ok(row)
    }

    /// The narration of a chapter may change while its text stays the same.
    fn check_script(&self, leaf: &Leaf<'_>, row: &ChapterState, changes: &mut Changes) {
        let edition = (leaf.book.to_owned(), leaf.lang.to_owned());
        if row.speech_hash == leaf.file.script || self.corpus.unread.contains(&edition) {
            return;
        }
        let (book, rendition, lang, rel) = leaf.key();
        let script = leaf.file.script.clone();
        changes.scripts.push((book, rendition, lang, rel, script));
    }

    /// Look for audio that cannot be served or does not fit. Audio without its
    /// object serves errors forever, so the chapter forgets it.
    async fn check_audio(
        &self,
        leaves: &BTreeMap<String, Leaf<'_>>,
        rows: &HashMap<String, ChapterState>,
        changes: &mut Changes,
        report: &mut SyncReport,
    ) -> Result<(), String> {
        for (path, leaf) in leaves {
            let Some(row) = rows.get(path) else { continue };
            let Some(audio) = &row.audio_hash else {
                continue;
            };
            // A new text decides about its audio in the publish itself.
            if row.content_hash != leaf.file.content_hash {
                continue;
            }
            let (book, rendition, lang, rel) = leaf.key();
            let named = (book, rendition, lang, rel, audio.clone());
            if row.audio_dangling
                || (self.cfg.repair && self.lacks([&row.audio_hash, &row.marks_hash]).await?)
            {
                report.dangling_audio += 1;
                tracing::warn!(path = %path, "audio object missing");
                changes.clear_audio.push(named);
            } else if self.cfg.repair && self.marks_are_stale(leaf, row).await? {
                report.stale_audio += 1;
                tracing::warn!(path = %path, "repair: audio marks do not fit the text");
                changes.remake_audio.push(named);
            }
        }
        Ok(())
    }

    /// Whether the marks count other segments than the reader shows (sentences
    /// of a script, units of a text). One segment more or less shifts every
    /// highlight after it. A reworded sentence only shifts the timing and is not
    /// noticed here.
    async fn marks_are_stale(&self, leaf: &Leaf<'_>, row: &ChapterState) -> Result<bool, String> {
        let Some(hash) = &row.marks_hash else {
            return Ok(false);
        };
        let text = leaf.read_text()?;
        let expected = if leaf.rendition == RenditionKind::Audio.as_str() {
            crate::content::spoken::spoken_sentences(&text).len()
        } else {
            crate::content::spoken::spoken_units(&text).len()
        };
        let bytes = self.store.files().get(hash).await?;
        let marks: Vec<serde_json::Value> =
            serde_json::from_slice(&bytes).map_err(|e| format!("decode marks: {e}"))?;
        Ok(marks.len() != expected)
    }
}

/// Recursively collect files under `root` that this edition includes, keyed by
/// path relative to the edition source.
pub(crate) fn walk(
    root: &Path,
    dir: &Path,
    ed: &crate::config::EditionState,
    out: &mut Vec<(String, PathBuf)>,
) -> Result<(), String> {
    let entries = std::fs::read_dir(dir).map_err(|e| format!("read dir {}: {e}", dir.display()))?;
    for entry in entries.filter_map(Result::ok) {
        let abs = entry.path();
        let Ok(rel_path) = abs.strip_prefix(root) else {
            continue;
        };
        let rel = rel_path.to_string_lossy().replace('\\', "/");
        if ed.exclude_set.is_match(&rel) {
            continue;
        }
        if abs.is_dir() {
            walk(root, &abs, ed, out)?;
        } else if ed.include_set.is_match(&rel) {
            out.push((rel, abs));
        }
    }
    Ok(())
}

/// Whether a chapter row already holds this leaf's content: same source bytes
/// and, for rendered (text / audiobook script) rows, the same renderer version.
/// Binary assets are not rendered, so a renderer bump leaves them current.
fn row_current(
    row: Option<&ChapterState>,
    content_hash: &str,
    rendered: bool,
    render_version: i32,
) -> bool {
    row.is_some_and(|row| {
        !row.content_missing
            && row.content_hash == content_hash
            && (!rendered || row.render_version == render_version)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Config, EditionState, RenditionState};
    use globset::GlobSetBuilder;
    use std::fs;

    use crate::store::content::ContentStore;

    /// The leaves of a DAG, which are its chapters and assets.
    fn leaves(dag: &Dag) -> usize {
        let is_leaf = |node: &&Node| matches!(node, Node::Leaf(_));
        dag.nodes.values().filter(is_leaf).count()
    }

    fn catalog_test_book() -> BookState {
        let empty_globs = || GlobSetBuilder::new().build().unwrap();
        BookState {
            speech: Default::default(),
            label: "Book".into(),
            slug: "book".into(),
            description: Some("Description".into()),
            tags: vec!["subject.natural-history".into()],
            collection: Some("Collection".into()),
            author: Some("Author".into()),
            cover: None,
            backdrop: None,
            default_rendition: RenditionKind::Text,
            renditions: vec![RenditionState {
                speech: Default::default(),
                kind: RenditionKind::Text,
                label: "Read".into(),
                default_lang: "en".into(),
                voice: None,
                layout: None,
                manifest: true,
                editions: vec![EditionState {
                    lang: "en".into(),
                    label: "English".into(),
                    source: PathBuf::from("content"),
                    include_set: empty_globs(),
                    exclude_set: empty_globs(),
                }],
            }],
        }
    }

    #[test]
    fn catalog_artwork_changes_deploy_root_without_content_operations() {
        let book = catalog_test_book();
        let old = Dag::build(Build::Tree(vec![(
            book.slug.clone(),
            Build::Tree(vec![(
                "@catalog".into(),
                catalog_marker(catalog_hash(
                    &book,
                    Some("cover"),
                    Some("old-backdrop"),
                    Some("old-card-backdrop"),
                )),
            )]),
        )]));
        let new = Dag::build(Build::Tree(vec![(
            book.slug.clone(),
            Build::Tree(vec![(
                "@catalog".into(),
                catalog_marker(catalog_hash(
                    &book,
                    Some("cover"),
                    Some("new-backdrop"),
                    Some("new-card-backdrop"),
                )),
            )]),
        )]));

        assert_ne!(
            old.root, new.root,
            "backdrop identity must invalidate the catalog"
        );
        assert!(
            leaves(&new) == 0,
            "a catalog marker must not become a synthetic chapter operation"
        );

        let old_card = Dag::build(Build::Tree(vec![(
            book.slug.clone(),
            Build::Tree(vec![(
                "@catalog".into(),
                catalog_marker(catalog_hash(
                    &book,
                    Some("cover"),
                    Some("backdrop"),
                    Some("old-card"),
                )),
            )]),
        )]));
        let new_card = Dag::build(Build::Tree(vec![(
            book.slug.clone(),
            Build::Tree(vec![(
                "@catalog".into(),
                catalog_marker(catalog_hash(
                    &book,
                    Some("cover"),
                    Some("backdrop"),
                    Some("new-card"),
                )),
            )]),
        )]));
        assert_ne!(
            old_card.root, new_card.root,
            "card rendition identity must invalidate the catalog"
        );
    }

    #[test]
    fn catalog_tags_change_deploy_root_without_content_operations() {
        let mut old_book = catalog_test_book();
        let mut new_book = old_book.clone();
        old_book.tags = vec!["field-notes".into()];
        new_book.tags = vec!["field-notes".into(), "subject.ecology".into()];

        let old = Dag::build(Build::Tree(vec![(
            old_book.slug.clone(),
            Build::Tree(vec![(
                "@catalog".into(),
                catalog_marker(catalog_hash(&old_book, None, None, None)),
            )]),
        )]));
        let new = Dag::build(Build::Tree(vec![(
            new_book.slug.clone(),
            Build::Tree(vec![(
                "@catalog".into(),
                catalog_marker(catalog_hash(&new_book, None, None, None)),
            )]),
        )]));

        assert_ne!(
            old.root, new.root,
            "tag identity must invalidate the catalog"
        );
        assert!(
            leaves(&new) == 0,
            "tag metadata must not become a synthetic chapter operation"
        );
    }

    #[test]
    fn catalog_layout_hash_is_stable_across_map_insertion_order() {
        let mut left = catalog_test_book();
        let mut right = catalog_test_book();
        let a = Layout {
            order: vec!["01.md".into()],
            ..Default::default()
        };
        let b = Layout {
            order: vec!["02.md".into()],
            ..Default::default()
        };
        let mut left_layout = Layout::default();
        left_layout.subtree.insert("a".into(), a.clone());
        left_layout.subtree.insert("b".into(), b.clone());
        let mut right_layout = Layout::default();
        right_layout.subtree.insert("b".into(), b);
        right_layout.subtree.insert("a".into(), a);
        left.renditions[0].layout = Some(left_layout);
        right.renditions[0].layout = Some(right_layout);

        assert_eq!(
            catalog_hash(&left, None, None, None),
            catalog_hash(&right, None, None, None),
            "hash-map iteration order must not churn the deploy root"
        );
    }

    fn state(content: &str, version: i32) -> ChapterState {
        ChapterState {
            book_slug: "b".into(),
            rendition: "text".into(),
            lang: "en".into(),
            rel_path: "00.md".into(),
            content_hash: content.into(),
            render_version: version,
            body_hash: Some("body".into()),
            asset_hash: None,
            audio_hash: None,
            marks_hash: None,
            speech_hash: None,
            content_missing: false,
            audio_dangling: false,
        }
    }

    #[test]
    fn row_gate_requires_matching_content_and_render_version() {
        let row = state("A", 2);
        assert!(row_current(Some(&row), "A", true, 2));
        assert!(!row_current(Some(&state("B", 2)), "A", true, 2));
        // Renderer bump re-renders text, but not unrendered binary assets.
        let old_render = state("A", 1);
        assert!(!row_current(Some(&old_render), "A", true, 2));
        assert!(row_current(Some(&old_render), "A", false, 2));
        // A row without its body holds nothing.
        let lost = ChapterState {
            content_missing: true,
            ..row
        };
        assert!(!row_current(Some(&lost), "A", true, 2));
        assert!(!row_current(None, "A", true, 2));
    }

    /// A corpus of one book, and the store it is published to.
    struct Site {
        dir: tempfile::TempDir,
        cfg: SyncCfg,
        store: SqliteStore,
    }

    impl Site {
        async fn new(files: &[(&str, &str)]) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let cfg = SyncCfg {
                narration_dir: None,
                body_v2: HashSet::new(),
                store: dir.path().join("store"),
                tts_voice: Some("en-US-AriaNeural".into()),
                text_audio: false,
                render_version: 1,
                repair: false,
                new_book_audio: true,
                no_audio: false,
            };
            let store = SqliteStore::open(&cfg.store).await.unwrap();
            let site = Self { dir, cfg, store };
            site.manifest("[[book]]\nlabel = \"IT\"\nslug = \"it\"\nsource = \"content\"\n");
            fs::create_dir_all(site.dir.path().join("content")).unwrap();
            for (name, text) in files {
                site.file(name, text);
            }
            site
        }

        fn manifest(&self, text: &str) {
            fs::write(self.dir.path().join("liveview.toml"), text).unwrap();
        }

        fn file(&self, name: &str, text: &str) {
            fs::write(self.dir.path().join("content").join(name), text).unwrap();
        }

        fn remove(&self, name: &str) {
            fs::remove_file(self.dir.path().join("content").join(name)).unwrap();
        }

        async fn try_sync(&self) -> Result<SyncReport, String> {
            let root = self.dir.path();
            let config = Config::load(&root.join("liveview.toml")).unwrap();
            run(&config.resolve(root).unwrap(), &self.cfg).await
        }

        async fn sync(&self) -> SyncReport {
            self.try_sync().await.unwrap()
        }

        async fn sql(&self, sql: &'static str) {
            sqlx::raw_sql(sql)
                .execute(self.store.db().pool())
                .await
                .unwrap();
        }

        async fn count(&self, sql: &'static str) -> i64 {
            sqlx::query_scalar(sql)
                .fetch_one(self.store.db().pool())
                .await
                .unwrap()
        }

        async fn text(&self, name: &str) -> Option<String> {
            let rows = self.store.chapter_states().await.unwrap();
            let row = rows.into_iter().find(|row| row.rel_path == name)?;
            let row = self
                .store
                .get_chapter(&row.book_slug, "text", &row.lang, name)
                .await;
            row.unwrap().and_then(|row| row.markdown)
        }
    }

    #[tokio::test]
    async fn default_publication_preserves_every_object_and_script() {
        use sha2::{Digest, Sha256};
        let site = Site::new(&[
            ("00.md", "# One\n\nhello"),
            ("01.md", "# Two\n\nworld"),
            ("pic.png", "not really an image"),
        ])
        .await;
        let first = site.sync().await;
        // Recorded with the version 1 publisher, including compressed bytes.
        assert_eq!(
            first.root,
            "33dbcfd157e6363b0cf886ef3465ca849003bbdeba7faabad7a57dc16e6c3065"
        );
        let mut digest = Sha256::new();
        for folder in ["objects", "scripts"] {
            let mut paths = Vec::new();
            for dir in fs::read_dir(site.cfg.store.join(folder)).unwrap() {
                for file in fs::read_dir(dir.unwrap().path()).unwrap() {
                    paths.push(file.unwrap().path());
                }
            }
            paths.sort();
            for path in paths {
                digest.update(path.file_name().unwrap().as_encoded_bytes());
                digest.update(fs::read(path).unwrap());
            }
        }
        assert_eq!(
            digest
                .finalize()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<Vec<_>>()
                .join(""),
            "ff59e279912ee08a5e6f67eab96bb65c0aee778cdd805d495a8a914c882e2f73"
        );
        assert!(!site.store.has_documents().await.unwrap());
    }

    async fn recording_site() -> (Site, PathBuf) {
        let mut site = Site::new(&[("one.md", "Tide")]).await;
        site.cfg.body_v2.insert("it".into());
        site.sync().await;
        let root = site.dir.path().join("recordings");
        let dir = root.join("it/text/default");
        fs::create_dir_all(&dir).unwrap();
        site.cfg.narration_dir = Some(root);
        let index = site
            .store
            .document_resources(Some("it"))
            .await
            .unwrap()
            .into_iter()
            .find(|r| r.name == "blocks")
            .unwrap();
        let data = site.store.files().get(&index.hash).await.unwrap();
        let list: serde_json::Value =
            serde_json::from_slice(&crate::store::bodies::gunzip(&data).unwrap()).unwrap();
        let block = &list["blocks"][0];
        let bundle = serde_json::json!({"schema":1,"contract":list["contract"],"lang":"default",
            "units":[{"block":block["id"],"blockHash":block["hash"]}],"audio":{"durationMs":2000}});
        fs::write(dir.join("one.md.json"), bundle.to_string()).unwrap();
        let audio = std::process::Command::new("ffmpeg")
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=24000:cl=mono",
                "-t",
                "2",
                "-f",
                "mp3",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(audio.status.success());
        fs::write(dir.join("one.md.mp3"), audio.stdout).unwrap();
        (site, dir)
    }

    async fn recording_answer(site: &Site, url: &str) -> serde_json::Value {
        use crate::http::tests::{app, body_bytes, get, state_over};
        use crate::server::catalog::Catalog;
        use std::sync::Arc;
        let client = app(state_over(
            Arc::new(site.store.clone()),
            Arc::new(site.store.files().clone()),
            Catalog::load(&site.store).await.unwrap(),
            None,
        ));
        let response = get(&client, url, &[]).await;
        assert_eq!(response.status(), 200, "{url}");
        serde_json::from_slice(&body_bytes(response).await).unwrap()
    }

    #[tokio::test]
    async fn recording_survives_ordinary_synthesis() {
        let (mut site, _) = recording_site().await;
        let job = site.store.claim_job(false).await.unwrap().unwrap();
        site.sync().await;
        let audio = site.store.put_blob(vec![1], "audio/x-caf").await.unwrap();
        let marks = site
            .store
            .put_blob(b"[1]".to_vec(), "application/json")
            .await
            .unwrap();
        assert!(site.store.finish_job(&job, &audio, &marks).await.unwrap());
        site.cfg.narration_dir = None;
        site.sql("UPDATE assets SET touched_at=0").await;
        site.sync().await;
        let answer = recording_answer(&site, "/api/manifest/it?body=2").await;
        let entry = &answer["chapters"][0];
        assert_eq!(entry["audio"]["hash"], audio);
        for kind in ["bundle", "sound"] {
            let hash = entry["document"]["recording"][kind]["hash"]
                .as_str()
                .unwrap();
            assert!(site.store.files().size(hash).await.unwrap().is_some());
        }
        site.file("one.md", "Dune");
        assert_eq!(site.sync().await.check_warnings, 1);
        let edited = recording_answer(&site, "/api/manifest/it?body=2").await;
        assert!(edited["chapters"][0]["document"]["recording"].is_null());
    }

    #[tokio::test]
    async fn recording_never_replaces_legacy_marks_even_after_rollback() {
        let (mut site, _) = recording_site().await;
        let job = site.store.claim_job(false).await.unwrap().unwrap();
        let audio = site.store.put_blob(vec![1], "audio/x-caf").await.unwrap();
        let marks = site
            .store
            .put_blob(b"[1]".to_vec(), "application/json")
            .await
            .unwrap();
        assert!(site.store.finish_job(&job, &audio, &marks).await.unwrap());
        let original = recording_answer(&site, "/api/manifest/it").await;
        site.sync().await;
        let during = recording_answer(&site, "/api/manifest/it").await;
        site.cfg.body_v2.clear();
        site.cfg.narration_dir = None;
        site.sync().await;
        let after = recording_answer(&site, "/api/manifest/it?body=2").await;
        for answer in [during, after] {
            assert_eq!(answer["chapters"], original["chapters"]);
        }
    }

    #[tokio::test]
    async fn recording_rejects_a_stale_unit_and_keeps_publishing_text() {
        let (site, dir) = recording_site().await;
        let valid = site.sync().await;
        let path = dir.join("one.md.json");
        let mut bundle: serde_json::Value = serde_json::from_slice(&read(&path).unwrap()).unwrap();
        let mut stale = bundle["units"][0].clone();
        stale["blockHash"] = "wrong".into();
        bundle["units"].as_array_mut().unwrap().push(stale);
        fs::write(path, bundle.to_string()).unwrap();
        let changed = site.sync().await;
        assert_ne!(changed.root, valid.root);
        assert_eq!(changed.check_warnings, 1);
        assert_eq!(
            site.count("SELECT count(*) FROM chapters WHERE marks_hash IS NOT NULL")
                .await,
            0
        );
        let answer = recording_answer(&site, "/api/manifest/it?body=2").await;
        assert!(answer["chapters"][0]["document"]["recording"].is_null());
        site.file("one.md", "Dune");
        assert_eq!(site.sync().await.rendered, 1);
    }

    #[tokio::test]
    async fn recording_uses_caf_and_is_backed_up_with_its_bundle() {
        let (mut site, dir) = recording_site().await;
        let before = recording_answer(&site, "/api/sizes?body=2").await;
        let first = site.sync().await;
        let answer = recording_answer(&site, "/api/manifest/it?body=2").await;
        let recording = &answer["chapters"][0]["document"]["recording"];
        let dag = recording_answer(&site, "/api/dag?body=2").await;
        let entry = dag["resources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["v"] == 2)
            .unwrap();
        assert_eq!(recording["sound"]["mime"], "audio/x-caf");
        assert_eq!(recording["duration_ms"], 2000);
        assert_eq!(entry["recording"], *recording);
        let after = recording_answer(&site, "/api/sizes?body=2").await;
        assert_eq!(before["text_bytes"], after["text_bytes"]);
        assert_eq!(after["audio_count"], 2);
        assert_eq!(
            after["audio_bytes"],
            recording["sound"]["bytes"].as_u64().unwrap()
                + recording["bundle"]["bytes"].as_u64().unwrap()
        );
        assert_eq!(
            recording["bundle"]["mime"],
            crate::store::bodies::BUNDLE_MIME
        );
        let backup: Vec<(String, String, String)> =
            sqlx::query_as(include_str!("../store/sql/export-references.sql"))
                .fetch_all(site.store.db().pool())
                .await
                .unwrap();
        for kind in ["sound", "bundle"] {
            let hash = recording[kind]["hash"].as_str().unwrap();
            assert!(backup.iter().any(|(_, h, _)| h == hash));
            let data = site.store.files().get(hash).await.unwrap();
            assert_eq!(recording[kind]["bytes"], data.len());
            if kind == "sound" {
                assert!(data.starts_with(b"caff"));
            }
        }
        site.cfg.repair = true;
        let same = site.sync().await;
        assert_eq!(same.root, first.root);
        assert_eq!(same.rendered, 0);
        fs::write(dir.join("one.md.json"), b"{").unwrap();
        let incomplete = site.sync().await;
        assert_eq!(incomplete.check_warnings, 1);
        assert_eq!(incomplete.root, first.root);
    }

    #[tokio::test]
    async fn recording_remux_failure_keeps_only_matching_audio_and_publishes_text() {
        let (site, dir) = recording_site().await;
        let url = "/api/manifest/it?body=2";
        let track = dir.join("one.md.mp3");
        let good = read(&track).unwrap();
        fs::write(&track, b"ID3damaged").unwrap();
        site.file("two.md", "Meadow");
        let failed = site.sync().await;
        assert_eq!(failed.check_warnings, 1);
        let answer = recording_answer(&site, url).await;
        assert_eq!(answer["chapters"].as_array().unwrap().len(), 2);
        assert!(answer["chapters"][0]["document"]["recording"].is_null());
        fs::write(&track, good).unwrap();
        site.sync().await;
        let original = recording_answer(&site, url).await;
        let pair = &original["chapters"][0]["document"]["recording"];
        assert!(pair.is_object());
        fs::write(&track, b"ID3damaged").unwrap();
        site.file("two.md", "Hill");
        let retry = site.sync().await;
        assert_eq!((retry.rendered, retry.check_warnings), (1, 1));
        assert_eq!(
            recording_answer(&site, url).await["chapters"][0]["document"]["recording"],
            *pair
        );
        site.file("one.md", "Cove");
        fs::remove_file(dir.join("one.md.json")).unwrap();
        assert_eq!(site.sync().await.rendered, 1);
        assert!(
            recording_answer(&site, url).await["chapters"][0]["document"]["recording"].is_null()
        );
    }

    #[tokio::test]
    async fn recording_repair_drops_either_missing_object_or_registration() {
        for part in ["bundle", "sound"] {
            for registration in [false, true] {
                let (mut site, _) = recording_site().await;
                let first = site.sync().await;
                let url = "/api/manifest/it?body=2";
                let answer = recording_answer(&site, url).await;
                let hash = answer["chapters"][0]["document"]["recording"][part]["hash"]
                    .as_str()
                    .unwrap();
                if registration {
                    sqlx::query("DELETE FROM assets WHERE content_hash = ?1")
                        .bind(hash)
                        .execute(site.store.db().pool())
                        .await
                        .unwrap();
                } else {
                    site.store.files().delete(hash).await.unwrap();
                }
                site.cfg.narration_dir = None;
                site.cfg.repair = true;
                let repaired = site.sync().await;
                assert_eq!(
                    repaired.check_warnings, 1,
                    "{part} registration={registration}"
                );
                assert_eq!(repaired.rendered, 0);
                assert_ne!(first.root, repaired.root);
                let page = &recording_answer(&site, url).await["chapters"][0]["document"];
                assert!(page["recording"].is_null());
                assert!(page["hash"].is_string());
                assert_eq!(site.sync().await.check_warnings, 0);
            }
        }
    }

    #[tokio::test]
    async fn both_readers_share_speech_but_only_one_gets_the_new_body() {
        use crate::http::tests::{app, body_bytes, get, state_over};
        use crate::server::catalog::Catalog;
        use crate::store::bodies::{DOCUMENT_MIME, gunzip, hash_of};
        use std::sync::Arc;
        let mut site = Site::new(&[
            ("one.md", "# First\n\n$x$\n\n![Blue](pic.png)"),
            ("other.md", "# Other"),
        ])
        .await;
        let image = |width| {
            image::RgbImage::new(width, 2)
                .save(site.dir.path().join("content/pic.png"))
                .unwrap()
        };
        image(3);
        let first = site.sync().await;
        let state = state_over(
            Arc::new(site.store.clone()),
            Arc::new(site.store.files().clone()),
            Catalog::load(&site.store).await.unwrap(),
            None,
        );
        let client = app(state.clone());
        let fetch = async |url: &str| {
            let response = get(&client, url, &[]).await;
            assert_eq!(response.status(), 200, "{url}");
            body_bytes(response).await
        };
        let json = async |url: &str| {
            serde_json::from_slice::<serde_json::Value>(&fetch(url).await).unwrap()
        };
        let url = "/api/file?path=it/one.md";
        let capable = "/api/file?path=it/one.md&body=2";
        let old = fetch(url).await;
        let dag = json("/api/dag").await;
        assert_eq!(fetch(capable).await, old);
        assert_eq!(json("/api/dag?body=2").await, dag);
        let jobs = site.count("SELECT count(*) FROM speech_jobs").await;
        let speech = async || {
            site.store
                .get_chapter("it", "text", "default", "one.md")
                .await
                .unwrap()
                .unwrap()
                .speech_hash
        };
        let original = speech().await;
        site.cfg.body_v2.insert("it".into());
        let next = site.sync().await;
        assert_ne!(next.root, first.root);
        assert_eq!((next.put, next.enqueued, next.rendered), (0, 0, 2));
        assert_eq!(jobs, site.count("SELECT count(*) FROM speech_jobs").await);
        assert_eq!(original, speech().await);
        assert_eq!(fetch(url).await, old);
        assert_eq!(fetch("/api/file?path=it/one.md&body=1").await, old);
        let bytes = fetch(capable).await;
        let hash = hash_of(DOCUMENT_MIME, &bytes).unwrap();
        let body: serde_json::Value = serde_json::from_slice(&gunzip(&bytes).unwrap()).unwrap();
        assert_eq!(body["v"], 2);
        assert_eq!(body["title"], "First");
        assert_eq!(body["contract"], 4);
        assert_eq!(body["outline"][0]["text"], "First");
        let resources = body["resources"].as_array().unwrap();
        assert_eq!(resources.len(), 4);
        let photo = resources
            .iter()
            .find(|r| r["name"] == "image:pic.png")
            .unwrap();
        assert_eq!(
            (photo["width"].as_u64(), photo["height"].as_u64()),
            (Some(3), Some(2))
        );
        assert_eq!(body.as_object().unwrap().len(), 7);
        assert!(body.get("source").is_none() && body.get("blocks").is_none());
        assert!(body["html"].as_str().unwrap().contains("data-block="));
        let new_dag = json("/api/dag?body=2").await;
        assert_eq!(new_dag["root"], json("/api/root?body=2").await["root"]);
        let entry = new_dag["resources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["hash"] == hash)
            .unwrap();
        assert_eq!(fetch(entry["url"].as_str().unwrap()).await, bytes);
        let blocks = &entry["blocks"];
        assert_eq!(blocks["hash"], body["blocksHash"]);
        let index = fetch(blocks["url"].as_str().unwrap()).await;
        assert_eq!(hash_of(DOCUMENT_MIME, &index).unwrap(), body["blocksHash"]);
        let list: serde_json::Value = serde_json::from_slice(&gunzip(&index).unwrap()).unwrap();
        assert_eq!(list["contract"], body["contract"]);
        assert_eq!(list["blocks"][0]["text"], "First");
        assert_eq!(
            entry["resources"].as_array().unwrap().len(),
            resources.len()
        );
        assert_eq!(
            get(&client, &format!("/api/blob/{hash}"), &[])
                .await
                .status(),
            404
        );
        for r in entry["resources"].as_array().unwrap() {
            let bytes = fetch(r["url"].as_str().unwrap()).await;
            assert_eq!(blake3::hash(&bytes).to_string(), r["hash"]);
            assert_eq!(r["bytes"], bytes.len());
        }
        let sizes = json("/api/sizes?body=2").await;
        assert_eq!(sizes["root"], new_dag["root"]);
        assert!(sizes["text_bytes"].as_u64().unwrap() > bytes.len() as u64);
        let book = json("/api/manifest/it?body=2").await;
        assert_eq!(book["chapters"][0]["document"]["hash"], hash);
        assert_eq!(&book["chapters"][0]["document"]["blocks"], blocks);
        let _ = json("/api/sizes").await;
        let legacy = json("/api/dag").await;
        for cache in [&state.sizes_cache, &state.dag_cache] {
            for (slot, answer) in cache.iter().zip([&legacy, &new_dag]) {
                assert_eq!(slot.lock().await.as_ref().unwrap().root, answer["root"]);
            }
        }
        // The book update timestamp moves the shelf. The chapter addresses
        // seen by an older reader, including speech, all stay put.
        let chapter_entries = |value: &serde_json::Value| {
            value["resources"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|item| item["kind"] != "list")
                .cloned()
                .collect::<Vec<_>>()
        };
        assert_eq!(
            chapter_entries(&json("/api/dag").await),
            chapter_entries(&dag)
        );
        assert!(
            json("/api/manifest/it").await["chapters"][0]
                .get("document")
                .is_none()
        );
        let same = site.sync().await;
        assert_eq!(same.rendered, 0);
        assert_eq!(same.root, next.root);
        site.cfg.render_version += 1;
        let bumped = site.sync().await;
        assert_ne!(bumped.root, same.root);
        assert_eq!(bumped.rendered, 0);
        assert_eq!(fetch(capable).await, bytes);
        site.cfg.render_version -= 1;
        assert_eq!(site.sync().await.root, same.root);
        site.sql("UPDATE assets SET touched_at=0").await;
        site.sync().await;
        let backup: Vec<(String, String, String)> =
            sqlx::query_as(include_str!("../store/sql/export-references.sql"))
                .fetch_all(site.store.db().pool())
                .await
                .unwrap();
        assert!(backup.iter().all(|(_, _, mime)| mime != "MISSING"));
        for r in site.store.document_resources(Some("it")).await.unwrap() {
            assert!(backup.iter().any(|(_, hash, _)| hash == &r.hash));
            assert!(site.store.files().size(&r.hash).await.unwrap().is_some());
        }
        image(4);
        let edited = site.sync().await;
        assert_ne!(edited.root, next.root);
        assert_eq!((edited.rendered, edited.enqueued), (1, 0));
        assert_eq!(speech().await, original);
        assert_ne!(fetch(capable).await, bytes);
        let before = site.store.manifest_root().await.unwrap();
        site.file("other.md", "# Other\n\n![Broken](absent.png)");
        let error = site.try_sync().await.unwrap_err();
        assert!(error.contains("other.md:3:"), "{error}");
        assert_eq!(site.store.manifest_root().await.unwrap(), before);
        assert_eq!(fetch(url).await, old);
        site.file("other.md", "# Other");
        image(3);
        site.cfg.body_v2.clear();
        let back = site.sync().await;
        assert_eq!(back.root, first.root);
        assert_eq!(fetch(capable).await, old);
        assert!(!site.store.has_documents().await.unwrap());
        site.sql("UPDATE assets SET touched_at=0").await;
        site.sync().await;
        assert!(site.store.files().size(&hash).await.unwrap().is_none());
        assert!(
            site.store
                .files()
                .size(body["blocksHash"].as_str().unwrap())
                .await
                .unwrap()
                .is_none()
        );
    }

    #[tokio::test]
    async fn a_document_error_keeps_its_book_and_publishes_the_others() {
        let mut site = Site::new(&[("one.md", "# Before"), ("two.md", "Keep")]).await;
        site.manifest(
            r#"[[book]]
label = "First"
slug = "it"
source = "content"
[[book]]
label = "Second"
slug = "other"
source = "more"
"#,
        );
        let more = site.dir.path().join("more");
        fs::create_dir(&more).unwrap();
        fs::write(more.join("next.md"), "Old").unwrap();
        site.cfg
            .body_v2
            .extend(["it".to_string(), "other".to_string()]);
        let first = site.sync().await;
        let tree = site.store.get_site_tree("text").await.unwrap();
        site.remove("two.md");
        site.file(
            "one.md",
            "# After\n\n![A](unknown.svg)\n\n![B](missing.png)",
        );
        site.file("unknown.svg", "<svg/>");
        fs::write(more.join("next.md"), "New").unwrap();
        let error = site.try_sync().await.unwrap_err();
        assert!(error.contains("one.md:5:"), "{error}");
        assert_ne!(
            site.store.manifest_root().await.unwrap().unwrap(),
            first.root
        );
        assert_eq!(site.store.get_site_tree("text").await.unwrap(), tree);
        assert_eq!(site.text("one.md").await.as_deref(), Some("# Before"));
        assert_eq!(site.text("two.md").await.as_deref(), Some("Keep"));
        assert_eq!(site.text("next.md").await.as_deref(), Some("New"));
        site.file("one.md", "# After\n\n![A](unknown.svg)");
        assert_eq!(site.sync().await.rendered, 1);
        assert_eq!(site.sync().await.rendered, 0);
        assert_eq!(site.text("two.md").await, None);
        let entries = site.store.document_resources(Some("it")).await.unwrap();
        let body = entries.iter().find(|r| r.name == "body").unwrap();
        let bytes = site.store.files().get(&body.hash).await.unwrap();
        let doc: serde_json::Value =
            serde_json::from_slice(&crate::store::bodies::gunzip(&bytes).unwrap()).unwrap();
        let svg = doc["resources"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["name"] == "image:unknown.svg")
            .unwrap();
        for key in ["width", "height"] {
            assert!(svg.get(key).unwrap().is_null());
        }
        // No chapter uses this image.
        site.file("unused.svg", "<svg/>");
        assert_eq!(site.sync().await.rendered, 0);
        #[cfg(unix)]
        {
            site.remove("unknown.svg");
            std::os::unix::fs::symlink("gone", site.dir.path().join("content/unknown.svg"))
                .unwrap();
            let error = site.try_sync().await.unwrap_err();
            assert!(error.contains("one.md:3:"), "{error}");
        }
    }

    #[tokio::test]
    async fn a_sync_applies_only_what_changed() {
        let site = Site::new(&[
            ("00.md", "# One\n\nhello"),
            ("01.md", "# Two\n\nworld"),
            ("pic.png", "not really an image"),
        ])
        .await;
        let first = site.sync().await;
        assert_eq!((first.put, first.deleted), (3, 0));
        assert_eq!(site.count("SELECT count(*) FROM chapters").await, 3);
        let tree = site.store.get_site_tree("text").await.unwrap().unwrap();
        assert!(tree.contains("it"), "text tree mentions the book: {tree}");

        let same = site.sync().await;
        assert_eq!((same.put, same.deleted, same.orphans_gc), (0, 0, 0));
        assert_eq!(same.root, first.root);

        site.file("00.md", "# One\n\nCHANGED");
        let edited = site.sync().await;
        assert_eq!((edited.put, edited.deleted), (1, 0));
        assert_ne!(edited.root, first.root);
        // The way back to an earlier text is a change too.
        site.file("00.md", "# One\n\nhello");
        let reverted = site.sync().await;
        assert_eq!((reverted.put, reverted.root), (1, first.root));
        assert_eq!(site.text("00.md").await.as_deref(), Some("# One\n\nhello"));

        site.remove("01.md");
        let report = site.sync().await;
        assert_eq!((report.put, report.deleted), (0, 1));
        assert_eq!(site.text("01.md").await, None);
        site.file("01.md", "# Two\n\nworld");
        let report = site.sync().await;
        assert_eq!((report.put, report.deleted), (1, 0));
    }

    #[tokio::test]
    async fn rows_that_differ_from_the_corpus_are_reconciled_under_the_same_root() {
        let site = Site::new(&[("00.md", "one"), ("01.md", "two"), ("02.md", "three")]).await;
        let root = site.sync().await.root;
        site.sql(
            "DELETE FROM chapters WHERE rel_path = '01.md';
             UPDATE chapters SET content_hash = 'stale' WHERE rel_path = '02.md';
             INSERT INTO chapters (book_slug, rendition, lang, rel_path, file_type, content_hash)
             VALUES ('it', 'text', 'en', 'ghost.md', 'markdown', 'x');",
        )
        .await;
        let report = site.sync().await;
        assert_eq!((report.put, report.deleted), (2, 1));
        assert_eq!(report.root, root);
        assert_eq!(site.text("01.md").await.as_deref(), Some("two"));
    }

    #[tokio::test]
    async fn a_lost_object_is_written_again() {
        let site = Site::new(&[("00.md", "one"), ("01.md", "two")]).await;
        site.sync().await;
        // A lost registration is noticed by every sync.
        let body = async |name: &'static str| {
            let rows = site.store.chapter_states().await.unwrap();
            let row = rows.into_iter().find(|row| row.rel_path == name);
            row.unwrap().body_hash.unwrap()
        };
        sqlx::query("DELETE FROM assets WHERE content_hash = ?1")
            .bind(body("00.md").await)
            .execute(site.store.db().pool())
            .await
            .unwrap();
        assert_eq!(site.sync().await.put, 1);
        // A lost file only by one that looks.
        let lost = body("01.md").await;
        site.store.files().delete(&lost).await.unwrap();
        assert_eq!(site.sync().await.put, 0);
        let repair = Site {
            cfg: SyncCfg {
                repair: true,
                store: site.cfg.store.clone(),
                tts_voice: None,
                ..site.cfg
            },
            ..site
        };
        let report = repair.sync().await;
        assert_eq!((report.put, report.skipped), (1, 1));
        assert_eq!(repair.text("01.md").await.as_deref(), Some("two"));
    }

    #[tokio::test]
    async fn an_unused_object_is_collected_after_its_grace_period() {
        let site = Site::new(&[("00.md", "one"), ("pic.png", "image")]).await;
        site.sync().await;
        let images = "SELECT count(*) FROM assets WHERE mime = 'image/png'";
        site.remove("pic.png");
        let report = site.sync().await;
        assert_eq!((report.deleted, report.orphans_gc), (1, 0));
        assert_eq!(site.count(images).await, 1);
        site.sql("UPDATE assets SET touched_at = 0").await;
        // The image, and the sidebar tree that listed it.
        assert!(site.sync().await.orphans_gc >= 1);
        assert_eq!(site.count(images).await, 0);
        assert_eq!(site.text("00.md").await.as_deref(), Some("one"));
        let report = site.sync().await;
        assert_eq!((report.put, report.deleted, report.orphans_gc), (0, 0, 0));
    }

    #[tokio::test]
    async fn an_interrupted_collection_does_not_block_the_next_sync() {
        let site = Site::new(&[("pic.png", "image")]).await;
        site.store
            .put_blob(b"image".to_vec(), "image/png")
            .await
            .unwrap();
        site.sql("UPDATE assets SET condemned_at = 1").await;
        assert_eq!(site.sync().await.orphans_gc, 1);
        let rows = site.store.chapter_states().await.unwrap();
        let hash = rows[0].asset_hash.as_ref().unwrap();
        assert_eq!(site.store.files().get(hash).await.unwrap(), b"image");
    }

    #[tokio::test]
    async fn a_failed_cleanup_does_not_fail_the_sync() {
        let site = Site::new(&[("00.md", "one")]).await;
        // An unused object that cannot be deleted, because its name is no key.
        site.sql("INSERT INTO assets VALUES ('x', 'image/png', 1, 0, NULL)")
            .await;
        assert_eq!(site.sync().await.orphans_gc, 0);
        assert_eq!(site.text("00.md").await.as_deref(), Some("one"));
        site.file("00.md", "two");
        site.sync().await;
        assert_eq!(site.text("00.md").await.as_deref(), Some("two"));
    }

    #[tokio::test]
    async fn a_failed_sync_leaves_the_library_as_it_was() {
        let site = Site::new(&[("00.md", "one")]).await;
        site.sync().await;
        let root = site.store.manifest_root().await.unwrap();
        site.file("00.md", "changed");
        fs::write(site.dir.path().join("content/01.md"), [0xff, 0xfe]).unwrap();
        assert!(site.try_sync().await.is_err());
        assert_eq!(site.store.manifest_root().await.unwrap(), root);
        assert_eq!(site.text("00.md").await.as_deref(), Some("one"));
        // It gave the lease back, so the next one does not wait.
        site.remove("01.md");
        assert_eq!(site.sync().await.put, 1);
    }

    #[tokio::test]
    async fn books_and_editions_that_left_the_manifest_go() {
        let site = Site::new(&[("00.md", "one")]).await;
        let book = |slug: &str| {
            format!("[[book]]\nlabel = \"B\"\nslug = \"{slug}\"\nsource = \"content\"\n")
        };
        site.manifest(&(book("it") + &book("other")));
        site.sync().await;
        assert_eq!(site.store.book_keys().await.unwrap().len(), 2);
        site.sql(
            "INSERT INTO editions (book_slug, rendition, lang, label, ord)
             VALUES ('it', 'text', 'zz', 'Z', 9);
             INSERT INTO renditions (book_slug, kind, label, default_lang, manifest, ord)
             VALUES ('it', 'audio', 'A', 'en', 0, 9);",
        )
        .await;
        site.manifest(&book("it"));
        assert_eq!(site.sync().await.deleted, 1);
        assert_eq!(site.store.book_keys().await.unwrap(), ["it"]);
        assert_eq!(site.store.rendition_keys().await.unwrap().len(), 1);
        assert_eq!(site.store.edition_keys().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_declared_narration_policy_replaces_the_stored_one() {
        let site = Site::new(&[]).await;
        site.manifest("[[shelf]]\npath = \"shelf\"\n");
        let text = site.dir.path().join("shelf/it/en");
        fs::create_dir_all(&text).unwrap();
        fs::write(text.join("00.md"), "one").unwrap();
        let book = "title = \"IT\"\ndefault_lang = \"en\"\n[langs.en]\nlabel = \"English\"\n";
        fs::write(site.dir.path().join("shelf/it/book.toml"), book).unwrap();
        site.sync().await;
        let stored: SpeechConfig = serde_json::from_str(r#"{"bitrate_kbps":128}"#).unwrap();
        let set = async || {
            site.store
                .set_speech_scope(Some("it"), Some("text"), None, &stored)
                .await
                .unwrap();
        };
        set().await;
        site.sync().await;
        let config = async || site.store.speech_config("it", "text").await.unwrap();
        assert_eq!(
            config().await,
            stored,
            "readers own it without a declaration"
        );
        let declared = format!("{book}[speech]\nspeed_percent = 110\n");
        fs::write(site.dir.path().join("shelf/it/book.toml"), declared).unwrap();
        let revision = site.store.state().await.unwrap().policy_revision;
        site.sync().await;
        let policy = site.store.speech_policy("it", "text").await.unwrap();
        assert_ne!(policy.book, SpeechConfig::default());
        let state = site.store.state().await.unwrap();
        assert_eq!(state.policy_revision, revision + 1);
        site.sync().await;
        let state = site.store.state().await.unwrap();
        assert_eq!(state.policy_revision, revision + 1, "declared once");
    }

    #[tokio::test]
    async fn a_deleted_chapter_takes_its_narration_job_along() {
        let site = Site::new(&[("00.md", "one"), ("01.md", "two")]).await;
        assert_eq!(site.sync().await.enqueued, 2);
        assert_eq!(site.sync().await.enqueued, 0);
        site.remove("01.md");
        assert_eq!(site.sync().await.deleted, 1);
        let jobs = "SELECT count(*) FROM speech_jobs";
        assert_eq!(site.count(jobs).await, 1);
        // Another text asks for other audio.
        site.file("00.md", "changed");
        assert_eq!(site.sync().await.enqueued, 1);
        assert_eq!(site.count(jobs).await, 1);
    }

    #[tokio::test]
    async fn audio_that_cannot_be_served_is_made_again() {
        let mut site = Site::new(&[("00.md", "one"), ("01.md", "two"), ("02.md", "three")]).await;
        assert_eq!(site.sync().await.enqueued, 3);
        // Three finished bakes. 01.md lost its registration, and the marks of
        // 02.md describe two segments of a text that has one.
        let audio = site.store.put_blob(vec![1], "audio/x-caf").await.unwrap();
        for (path, marks) in [("00.md", "[1]"), ("02.md", "[1,2]")] {
            let marks = marks.as_bytes().to_vec();
            let marks = site
                .store
                .put_blob(marks, "application/json")
                .await
                .unwrap();
            sqlx::query(
                "UPDATE chapters SET audio_hash = ?1, marks_hash = ?2,
                     audio_voice = 'en-US-AriaNeural', audio_speech_hash = speech_hash
                 WHERE rel_path = ?3",
            )
            .bind(&audio)
            .bind(marks)
            .bind(path)
            .execute(site.store.db().pool())
            .await
            .unwrap();
        }
        site.sql(
            "UPDATE chapters SET audio_hash = 'lost', marks_hash = 'lost',
                 audio_voice = 'en-US-AriaNeural', audio_speech_hash = speech_hash
             WHERE rel_path = '01.md';
             DELETE FROM speech_jobs;",
        )
        .await;
        let report = site.sync().await;
        assert_eq!((report.dangling_audio, report.enqueued), (1, 1));
        let queued = "SELECT count(*) FROM speech_jobs
                      WHERE rel_path = '01.md' AND status = 'queued'";
        assert_eq!(site.count(queued).await, 1);
        let report = site.sync().await;
        assert_eq!((report.dangling_audio, report.enqueued), (0, 0));
        site.cfg.repair = true;
        let report = site.sync().await;
        assert_eq!((report.stale_audio, report.enqueued), (1, 1));
        site.store.files().delete(&audio).await.unwrap();
        // One object was the audio of two chapters, and one of them has its job.
        let report = site.sync().await;
        assert_eq!((report.dangling_audio, report.enqueued), (2, 1));
        let baked = "SELECT count(*) FROM chapters WHERE audio_hash IS NOT NULL";
        assert_eq!(site.count(baked).await, 0);
    }

    #[test]
    fn new_book_audio_defaults_to_on() {
        use crate::cli::{Cli, Command, NewBookAudio};
        use clap::Parser;
        for (flags, on) in [
            (vec![], true),
            (vec!["--new-book-audio", "on"], true),
            (vec!["--new-book-audio", "off"], false),
        ] {
            let cli = Cli::try_parse_from(
                ["liveview", "sync", "--store", "store"]
                    .into_iter()
                    .chain(flags),
            )
            .unwrap();
            let Some(Command::Sync(args)) = cli.command else {
                panic!("expected sync")
            };
            assert_eq!(matches!(args.new_book_audio, NewBookAudio::On), on);
        }
    }

    #[tokio::test]
    async fn new_book_audio_only_sets_the_initial_switch() {
        for on in [false, true] {
            let mut site = Site::new(&[("one.md", "A chapter.")]).await;
            site.cfg.new_book_audio = on;
            site.cfg.no_audio = true;
            assert_eq!(site.sync().await.enqueued, 0);
            assert_eq!(site.store.audio_on("it").await.unwrap(), on);
            // The server reopens the store and runs this pass at startup and daily.
            let restarted = SqliteStore::open(&site.cfg.store).await.unwrap();
            assert_eq!(restarted.queue_missing(None).await.unwrap(), u64::from(on));
            assert_eq!(restarted.queue_missing(None).await.unwrap(), 0);
            site.cfg.new_book_audio = !on;
            site.cfg.no_audio = false;
            site.sync().await;
            assert_eq!(site.store.audio_on("it").await.unwrap(), on);
            assert_eq!(
                site.count("SELECT count(*) FROM speech_jobs").await,
                if on { 1 } else { 0 }
            );
        }
    }

    #[tokio::test]
    async fn a_declared_voice_makes_the_audio_of_its_book_again() {
        let mut site = Site::new(&[]).await;
        site.cfg.new_book_audio = false;
        site.manifest("[[shelf]]\npath = \"shelf\"\n");
        for slug in ["ebb", "it"] {
            let text = site.dir.path().join("shelf").join(slug).join("en");
            fs::create_dir_all(&text).unwrap();
            for path in ["00.md", "01.md"] {
                fs::write(text.join(path), format!("{slug} {path}")).unwrap();
            }
        }
        let declare = |slug: &str, speech: &str| {
            let book = "default_lang = \"en\"\n[langs.en]\nlabel = \"English\"\n";
            let book = format!("title = \"{slug}\"\n{book}[speech]\n{speech}\n");
            fs::write(
                site.dir.path().join("shelf").join(slug).join("book.toml"),
                book,
            )
            .unwrap();
        };
        // `generation` is the switch of a book that is new.
        declare("it", "generation = \"all\"");
        declare("ebb", "generation = \"on_demand\"");
        assert_eq!(site.sync().await.enqueued, 2);
        assert!(site.store.audio_on("it").await.unwrap());
        assert!(!site.store.audio_on("ebb").await.unwrap());
        declare("ebb", "generation = \"all\"");
        assert_eq!(site.sync().await.enqueued, 0, "readers own it afterwards");
        site.store.set_audio("ebb", true, None, None).await.unwrap();
        let audio = site.store.put_blob(vec![1], "audio/x-caf").await.unwrap();
        while let Some(job) = site.store.claim_job(false).await.unwrap() {
            assert!(site.store.finish_job(&job, &audio, &audio).await.unwrap());
        }
        declare("ebb", "default_voice = \"kokoro:af_heart\"");
        assert_eq!(site.sync().await.enqueued, 2);
        // The old audio plays until then.
        let baked = "SELECT count(*) FROM chapters WHERE audio_hash IS NOT NULL";
        assert_eq!(site.count(baked).await, 4);
        assert_eq!(site.sync().await.enqueued, 0);
    }

    #[tokio::test]
    async fn a_publish_queues_its_changed_voices_itself() {
        let mut site = Site::new(&[]).await;
        site.manifest("[[shelf]]\npath = \"shelf\"\n");
        let book = site.dir.path().join("shelf/it");
        fs::create_dir_all(book.join("en")).unwrap();
        fs::write(book.join("en/00.md"), "Words").unwrap();
        let declare = |voice: &str| {
            let toml = "title = \"IT\"\ndefault_lang = \"en\"\n[langs.en]\nlabel = \"English\"\n";
            let toml = format!("{toml}[renditions.text]\nvoice = \"{voice}\"\n");
            fs::write(book.join("book.toml"), toml).unwrap();
        };
        declare("en-US-AriaNeural");
        site.sync().await;
        let audio = site.store.put_blob(vec![1], "audio/x-caf").await.unwrap();
        let job = site.store.claim_job(false).await.unwrap().unwrap();
        assert!(site.store.finish_job(&job, &audio, &audio).await.unwrap());
        declare("en-US-GuyNeural");
        site.cfg.narration_dir = Some(site.dir.path().to_owned());

        let store = &site.store;
        let root = site.dir.path();
        let config = Config::load(&root.join("liveview.toml")).unwrap();
        let resolved = config.resolve(root).unwrap();
        let lease = store.lease().await.unwrap();
        let corpus = scan(store, &resolved, &HashSet::new()).await.unwrap();
        let mut seen = store.state().await.unwrap();
        let before = (
            store.policies().await.unwrap(),
            store.voices().await.unwrap(),
        );
        let run = Run {
            store,
            resolved: &resolved,
            cfg: &site.cfg,
            corpus: &corpus,
        };
        let mut written = HashMap::new();
        let decided = run.decide(&seen, (&before.0, &before.1), &mut written);
        let (changes, target, _) = decided.await.unwrap();
        let jobs = "SELECT count(*) FROM speech_jobs WHERE status = 'queued'";
        let current = seen.root_hash.replace("other".into());
        assert!(
            !store
                .publish(&lease, &seen, &changes, &target)
                .await
                .unwrap()
        );
        assert_eq!(site.count(jobs).await, 0, "nothing was published");
        seen.root_hash = current;
        // Whatever stops the sync after this, the job is there.
        assert!(
            store
                .publish(&lease, &seen, &changes, &target)
                .await
                .unwrap()
        );
        assert_eq!(site.count(jobs).await, 1);
        assert_eq!(store.voices().await.unwrap(), run.declared_voices());
    }

    #[tokio::test]
    async fn a_pack_follows_the_default_language_and_goes_with_the_last_text() {
        let site = Site::new(&[]).await;
        site.manifest("[[shelf]]\npath = \"shelf\"\n");
        let book = site.dir.path().join("shelf/it");
        for lang in ["en", "de", "fr"] {
            fs::create_dir_all(book.join(lang)).unwrap();
            fs::write(book.join(lang).join("00.md"), format!("Text {lang}")).unwrap();
            if lang != "fr" {
                let script = format!("Script {lang}");
                fs::write(book.join(lang).join("00.spoken.md"), script).unwrap();
            }
        }
        let declare = |lang: &str| {
            let langs = ["en", "de", "fr"].map(|l| format!("[langs.{l}]\nlabel = \"{l}\"\n"));
            let toml = format!(
                "title = \"IT\"\ndefault_lang = \"{lang}\"\n{}",
                langs.concat()
            );
            fs::write(book.join("book.toml"), toml).unwrap();
        };
        // The transcript of the French text, which has no script of its own.
        let borrowed = async || {
            let hash = site.store.book_pack("it").await.unwrap().unwrap();
            let packed = site.store.files().get(&hash).await.unwrap();
            let lines = crate::store::bodies::gunzip(&packed).unwrap();
            let name = format!("{}:spoken:", blake3::hash(b"Text fr").to_hex());
            let lines = String::from_utf8(lines).unwrap();
            let line = lines.lines().find(|line| line.contains(&name)).unwrap();
            let line: serde_json::Value = serde_json::from_str(line).unwrap();
            let part = |name: &str| line[name].as_str().unwrap().to_owned();
            (part("hash"), part("body"))
        };
        declare("en");
        site.sync().await;
        let english = borrowed().await;
        assert!(english.1.contains("Script en"), "{}", english.1);
        declare("de");
        assert_eq!(site.sync().await.put, 0);
        let german = borrowed().await;
        assert!(german.1.contains("Script de"), "{}", german.1);
        assert_ne!(
            german.0, english.0,
            "another transcript has another address"
        );

        for lang in ["en", "de", "fr"] {
            fs::write(book.join(lang).join("pic.png"), "picture").unwrap();
            fs::remove_file(book.join(lang).join("00.md")).unwrap();
            let _ = fs::remove_file(book.join(lang).join("00.spoken.md"));
        }
        site.sync().await;
        assert_eq!(site.store.book_pack("it").await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_new_text_builds_the_pack_of_its_book_and_new_audio_does_not() {
        let site = Site::new(&[("00.md", "one"), ("01.md", "two")]).await;
        site.sync().await;
        let pack = async || site.store.book_pack("it").await.unwrap().unwrap();
        let first = pack().await;
        let job = site.store.claim_job(false).await.unwrap().unwrap();
        let audio = site.store.put_blob(vec![1], "audio/x-caf").await.unwrap();
        let marks = site.store.put_blob(b"[1]".to_vec(), "application/json");
        let marks = marks.await.unwrap();
        assert!(site.store.finish_job(&job, &audio, &marks).await.unwrap());
        site.sync().await;
        assert_eq!(pack().await, first);
        site.file("01.md", "changed");
        site.sync().await;
        let second = pack().await;
        assert_ne!(second, first);
        // A file that moved in from an earlier version has none yet.
        site.sql("UPDATE books SET pack_hash = NULL").await;
        site.sync().await;
        assert_eq!(pack().await, second);
        // The pack is kept like any object that is named, and the old one goes.
        site.sql("UPDATE assets SET touched_at = 0").await;
        assert!(site.sync().await.orphans_gc >= 1);
        assert!(site.store.files().get(&second).await.is_ok());
        assert!(site.store.files().get(&first).await.is_err());
        site.store.files().delete(&second).await.unwrap();
        let repair = Site {
            cfg: SyncCfg {
                repair: true,
                store: site.cfg.store.clone(),
                tts_voice: None,
                ..site.cfg
            },
            ..site
        };
        repair.sync().await;
        assert!(repair.store.files().get(&second).await.is_ok());
    }

    #[tokio::test]
    async fn an_edited_sidecar_changes_the_script_and_not_the_text() {
        let table = "| a | b |\n|---|---|\n| 1 | 2 |\n";
        let site = Site::new(&[]).await;
        site.manifest("[[shelf]]\npath = \"shelf\"\n");
        let book = site.dir.path().join("shelf/it");
        fs::create_dir_all(book.join("en")).unwrap();
        fs::create_dir_all(book.join(".narration")).unwrap();
        fs::write(book.join("en/00.md"), table).unwrap();
        let toml = "title = \"IT\"\ndefault_lang = \"en\"\n[langs.en]\nlabel = \"English\"\n";
        fs::write(book.join("book.toml"), toml).unwrap();
        let units = crate::content::spoken::spoken_units(table);
        let key = crate::content::speakable::narration_keys(&units, "en").remove(0);
        let narrate = |text: &str| {
            let entry = serde_json::json!({"text": text, "kind": "table"});
            let sidecar = serde_json::json!({"schema": 1, "entries": {(key.clone()): entry}});
            fs::write(book.join(".narration/en.json"), sidecar.to_string()).unwrap();
        };
        let script = async || {
            let row = site.store.get_chapter("it", "text", "en", "00.md").await;
            let row = row.unwrap().unwrap();
            let texts = site.store.speech_script(&row).await.unwrap();
            (texts, row.audio_hash.is_some())
        };
        site.sync().await;
        assert!(script().await.0.is_empty());
        narrate("Two rows");
        assert_eq!(
            (site.sync().await.put, script().await.0),
            (0, vec!["Two rows".into()])
        );
        let audio = site.store.put_blob(vec![1], "audio/x-caf").await.unwrap();
        let job = site.store.claim_job(false).await.unwrap().unwrap();
        assert!(site.store.finish_job(&job, &audio, &audio).await.unwrap());
        narrate("One row");
        assert_eq!(site.sync().await.enqueued, 1);
        assert_eq!(script().await, (vec!["One row".into()], true));
        // A sidecar that cannot be read makes no audio again.
        fs::write(book.join(".narration/en.json"), "{").unwrap();
        assert_eq!(site.sync().await.enqueued, 0);
        assert_eq!(script().await, (vec!["One row".into()], true));
    }
}
