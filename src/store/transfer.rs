//! Moving in from the PostgreSQL store of an earlier version, and the way back
//! for what the reader wrote.
//!
//! `sql/postgres/export.sql` writes one JSON line for each row. The import puts
//! them into a new store and then compares every value, every text and every
//! object with the export. Only a store without any difference gets its name, so
//! a server never opens an unfinished one.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::BufRead;
use std::path::{Path, PathBuf};

use futures_util::{StreamExt, stream};
use serde_json::{Value as Json, json};
use sha2::{Digest, Sha256};

use super::bodies::{self, Body};
use super::content::{BlobStore, ContentStore};
use super::db::{Statement, Value, generated, lists, statement};
use super::files::{create_private_dir, try_lock};
use super::migrate::script_of;
use super::scripts;
use super::sqlite::{DATABASE, SqliteStore};
use crate::content::narration::NarrationStore;
use crate::speech::SpeechConfig;

/// The name of the database until the import is verified.
const IMPORTING: &str = "liveview.db.import";
/// Rows in one transaction.
const ROWS: usize = 500;
/// Differences that are shown; the rest is counted.
const SHOWN: usize = 20;

/// A table whose rows are copied as they are. The export has the same columns.
struct Table {
    name: &'static str,
    /// How many of the first columns are the primary key.
    key: usize,
    /// Separated by spaces.
    columns: &'static str,
}

const fn table(name: &'static str, key: usize, columns: &'static str) -> Table {
    Table { name, key, columns }
}

/// In an order that satisfies the foreign keys.
const TABLES: [Table; 10] = [
    table(
        "books",
        1,
        "slug label description tags collection author cover_hash backdrop_hash \
         card_backdrop_hash default_rendition subtree_hash created_at updated_at",
    ),
    table(
        "renditions",
        2,
        "book_slug kind label default_lang voice manifest ord",
    ),
    table("editions", 3, "book_slug rendition lang label ord"),
    table(
        "chapters",
        4,
        "book_slug rendition lang rel_path file_type content_hash render_version body_hash \
         html_bytes asset_hash audio_hash marks_hash audio_voice",
    ),
    table("assets", 1, "content_hash mime size touched_at"),
    table("speech_policy", 2, "book_slug rendition config"),
    table("progress", 1, "path scroll updated_at"),
    table("settings", 1, "key value updated_at"),
    table("library_state", 1, "id revision snapshot"),
    table("library_history", 1, "revision snapshot created_at"),
];

/// Exported tables that have no table here: what they say is in the scripts, in
/// `speech_jobs` and in the switch of each book. `audio_tasks` and
/// `speech_preparation` are not needed at all, because the server finds missing
/// audio by itself.
const FOLDED: [&str; 4] = [
    "audio_tasks",
    "speech_audio",
    "speech_preparation",
    "narration",
];

type Object = serde_json::Map<String, Json>;

impl Table {
    fn columns(&self) -> impl Iterator<Item = &'static str> {
        self.columns.split_whitespace()
    }

    fn insert(&self, values: Vec<Value>) -> Statement {
        let marks: Vec<String> = (1..=values.len()).map(|n| format!("?{n}")).collect();
        let sql = format!(
            "INSERT INTO {} ({}) VALUES ({})",
            self.name,
            self.columns().collect::<Vec<_>>().join(", "),
            marks.join(", ")
        );
        generated(self.name, sql, values)
    }

    fn select(&self) -> Statement {
        let sql = format!(
            "SELECT {} FROM {}",
            self.columns().collect::<Vec<_>>().join(", "),
            self.name
        );
        generated(self.name, sql, Vec::new())
    }

    fn values(&self, row: &Object) -> Result<Vec<Value>, String> {
        if row.len() != self.columns().count() {
            return Err(format!("{}: a row with other columns", self.name));
        }
        self.columns()
            .map(|column| {
                let say = || format!("{}: a row without a usable {column}", self.name);
                Ok(match row.get(column).ok_or_else(say)? {
                    Json::Null if column == "subtree_hash" => {
                        return Err(
                            "a book is not in the deployed tree; run a sync with the earlier \
                             version, then export again"
                                .into(),
                        );
                    }
                    Json::Null => Value::Null,
                    Json::Bool(value) => Value::from(*value),
                    Json::Number(value) => Value::Int(value.as_i64().ok_or_else(say)?),
                    Json::String(value) if column == "scroll" => {
                        Value::Real(value.parse().map_err(|_| say())?)
                    }
                    Json::String(value) => Value::from(value),
                    value @ Json::Array(_) => Value::Text(value.to_string()),
                    Json::Object(_) => return Err(say()),
                })
            })
            .collect()
    }

    fn name_of(&self, values: &[Value]) -> String {
        format!("{} {:?}", self.name, &values[..self.key])
    }
}

/// What to import, and into which store directory.
pub struct Import<'a> {
    pub store: &'a Path,
    pub export: &'a Path,
    /// The objects of the earlier store, one file for each key.
    pub objects: Option<&'a Path>,
    /// The books whose audio is on from the start. It is off for all others,
    /// which keep and play the audio they have.
    pub audio: &'a [String],
}

/// An import that is complete and verified, but has no name yet.
pub struct Imported {
    store: SqliteStore,
    dir: PathBuf,
    /// No other import touches the directory until the store has its name.
    _lock: std::fs::File,
    pub summary: String,
}

#[derive(serde::Deserialize)]
struct Export {
    format: u32,
    state: Object,
    rows: HashMap<String, u64>,
}

/// Every difference, so that one run shows all of them.
#[derive(Default)]
struct Problems(Vec<String>);

impl Problems {
    fn stop(self) -> Result<(), String> {
        if self.0.is_empty() {
            return Ok(());
        }
        let more = self.0.len().saturating_sub(SHOWN);
        let mut text = format!("{} difference(s):", self.0.len());
        for problem in self.0.iter().take(SHOWN) {
            text.push_str("\n  ");
            text.push_str(problem);
        }
        if more > 0 {
            text.push_str(&format!("\n  and {more} more"));
        }
        Err(text)
    }
}

pub async fn import(job: &Import<'_>) -> Result<Imported, String> {
    let text = std::fs::read_to_string(job.export.join("export.json"))
        .map_err(|error| format!("export.json: {error}"))?;
    let export: Export =
        serde_json::from_str(&text).map_err(|error| format!("export.json: {error}"))?;
    if export.format != 1 {
        return Err(format!("export format {} is not known", export.format));
    }
    create_private_dir(job.store).map_err(|error| format!("store: {error}"))?;
    let lock = try_lock(job.store)?.ok_or_else(|| {
        let dir = job.store.display();
        format!("{dir}: another import or a sync is running")
    })?;
    let named = job.store.join(DATABASE);
    if named.exists() {
        return Err(format!("{} exists already", named.display()));
    }
    // Left by an import that stopped. Its objects are fine to use again.
    for suffix in ["", "-wal", "-shm"] {
        let path = job.store.join(format!("{IMPORTING}{suffix}"));
        match std::fs::remove_file(&path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!("{}: {error}", path.display()));
            }
            _ => {}
        }
    }
    let store = SqliteStore::open_as(job.store, IMPORTING).await?;
    match fill(&store, job, &export).await {
        Ok(summary) => Ok(Imported {
            store,
            dir: job.store.to_owned(),
            _lock: lock,
            summary,
        }),
        Err(error) => {
            close_unfinished(&store).await;
            Err(error)
        }
    }
}

/// Wait until no connection is open. One that is still closing would remove files
/// of the next attempt, which have the same names.
async fn close_unfinished(store: &SqliteStore) {
    if let Err(error) = store.db.clone().close().await {
        tracing::warn!(%error, "the unfinished store was not closed");
    }
}

/// Fill the empty `store`, and compare it with the export. Returns what was done.
async fn fill(store: &SqliteStore, job: &Import<'_>, export: &Export) -> Result<String, String> {
    let source = job
        .objects
        .map_or_else(|| job.export.join("objects"), Path::to_owned);
    let (derivatives, ignored) = copy_objects(store, job.export, &source).await?;
    write_rows(store, job.export, export).await?;
    let narrated = write_speech(store, job).await?;
    let packs = store.pack_all().await?;
    verify(store, job.export, export).await?;
    verify_speech(store, job, &narrated).await?;
    let books = store.list_books().await?;
    let on = job.audio.iter().collect::<HashSet<_>>().len();
    let rows: u64 = export.rows.values().sum();
    let objects = &export.rows["assets"];
    Ok(format!(
        "imported and verified {rows} rows, {objects} objects and {derivatives} derivatives; \
             left out {ignored} files that the export does not name; wrote {} scripts and took over \
             {} other voices; wrote {packs} book packs; audio is on for {on} books and off for {}",
        narrated.scripts,
        narrated.voices.len(),
        books.len() - on
    ))
}

impl Imported {
    pub fn store(&self) -> &SqliteStore {
        &self.store
    }

    /// Leave the store without its name; the next import begins again.
    pub async fn abandon(self) {
        close_unfinished(&self.store).await;
    }

    /// Give the store its name. Nothing is overwritten.
    pub async fn finish(self) -> Result<String, String> {
        // The devices learn of the switches, which the lists of voices name.
        self.store.db.batch(vec![statement("epoch_move")]).await?;
        self.store.db.close().await?;
        let importing = self.dir.join(IMPORTING);
        let named = self.dir.join(DATABASE);
        std::fs::hard_link(&importing, &named)
            .map_err(|error| format!("{}: {error}", named.display()))?;
        std::fs::remove_file(&importing)
            .and_then(|()| std::fs::File::open(&self.dir)?.sync_all())
            .map_err(|error| format!("{}: {error}", importing.display()))?;
        Ok(self.summary)
    }
}

/// Call `each` with every row of an exported table; returns their number.
async fn read_rows(
    export: &Path,
    table: &str,
    mut each: impl AsyncFnMut(Object) -> Result<(), String>,
) -> Result<u64, String> {
    let name = format!("{table}.jsonl");
    let file =
        std::fs::File::open(export.join(&name)).map_err(|error| format!("{name}: {error}"))?;
    let mut count = 0;
    for line in std::io::BufReader::new(file).lines() {
        count += 1;
        let say = |error: &dyn std::fmt::Display| format!("{name} line {count}: {error}");
        let line = line.map_err(|error| say(&error))?;
        let row = serde_json::from_str(&line).map_err(|error| say(&error))?;
        each(row).await?;
    }
    Ok(count)
}

fn text<'a>(row: &'a Object, column: &str) -> Option<&'a str> {
    row.get(column).and_then(Json::as_str)
}

/// Copy the registered objects and what is derived from them. What an earlier
/// attempt left is not trusted: afterwards the store has what `source` has.
/// Returns how many derivatives there are, and how many files were left out.
async fn copy_objects(
    store: &SqliteStore,
    export: &Path,
    source: &Path,
) -> Result<(usize, usize), String> {
    let mut registered = HashSet::new();
    read_rows(export, "assets", async |row| {
        registered.extend(text(&row, "content_hash").map(str::to_owned));
        Ok(())
    })
    .await?;
    let mut keys = Vec::new();
    let (mut derivatives, mut ignored) = (0, 0);
    let entries =
        std::fs::read_dir(source).map_err(|error| format!("{}: {error}", source.display()))?;
    for entry in entries {
        let name = entry.map_err(|error| error.to_string())?.file_name();
        let key = name.to_string_lossy().into_owned();
        let hash = key.split('.').next().unwrap_or_default();
        if !registered.contains(hash) {
            ignored += 1;
            continue;
        }
        derivatives += usize::from(hash != key);
        keys.push(key);
    }
    let copied: HashSet<&str> = keys.iter().map(String::as_str).collect();
    let mut problems = Problems::default();
    for hash in registered
        .iter()
        .filter(|hash| !copied.contains(hash.as_str()))
    {
        problems
            .0
            .push(format!("object {hash}: not in {}", source.display()));
    }
    problems.stop()?;
    for key in store.files.keys().map_err(|error| error.to_string())? {
        // Bodies and trees are made here and never have a derivative.
        if key.contains('.') && !copied.contains(key.as_str()) {
            store.files.delete(&key).await?;
        }
    }
    let copies = stream::iter(keys).map(|key| async move {
        let bytes = tokio::fs::read(source.join(&key))
            .await
            .map_err(|error| format!("object {key}: {error}"))?;
        if store.files.size(&key).await?.is_some() && store.files.get(&key).await? != bytes {
            store.files.delete(&key).await?;
        }
        store.files.put_if_absent(&key, bytes, "").await
    });
    let copies: Vec<Result<(), String>> = copies.buffer_unordered(8).collect().await;
    copies.into_iter().collect::<Result<(), String>>()?;
    Ok((derivatives, ignored))
}

/// The columns of an exported chapter that its row here does not have.
const TEXTS: [&str; 4] = ["html", "markdown", "html_sha256", "markdown_sha256"];

/// A text that is not in the file at all must not pass for a chapter without one.
fn check_texts(row: &Object) -> Result<(), String> {
    for column in TEXTS {
        if !matches!(row.get(column), Some(Json::Null | Json::String(_))) {
            return Err(format!("chapters: a row without a usable {column}"));
        }
    }
    Ok(())
}

/// The body of an exported chapter. An asset has none.
fn body_of(row: &Object) -> Option<Body> {
    let part = |column| text(row, column).map(str::to_owned);
    let (html, source) = (part("html"), part("markdown"));
    (html.is_some() || source.is_some()).then(|| Body::new(html, source))
}

/// The exported chapter as the new row, with the body named `hash`.
fn chapter_row(mut row: Object, hash: Option<String>) -> Object {
    let html_bytes = text(&row, "html").map(str::len);
    for column in TEXTS {
        row.remove(column);
    }
    row.insert("body_hash".into(), json!(hash));
    row.insert("html_bytes".into(), json!(html_bytes));
    row
}

async fn write_rows(store: &SqliteStore, export: &Path, all: &Export) -> Result<(), String> {
    // The new store has a default here, and the export has the row itself.
    store.db.execute(statement("import_clear")).await?;
    for table in &TABLES {
        let mut batch = Vec::new();
        let count = read_rows(export, table.name, async |mut row| {
            if table.name == "speech_policy" {
                row = policy_row(row)?;
            }
            if table.name == "chapters" {
                check_texts(&row)?;
                let hash = match body_of(&row) {
                    Some(body) => Some(store.put_body(&body).await?),
                    None => None,
                };
                row = chapter_row(row, hash);
            }
            batch.push(table.insert(table.values(&row)?));
            if batch.len() == ROWS {
                store.db.batch(std::mem::take(&mut batch)).await?;
            }
            Ok(())
        })
        .await
        .map_err(explain)?;
        store.db.batch(batch).await.map_err(explain)?;
        check_count(all, table.name, count)?;
    }
    for table in FOLDED {
        let count = read_rows(export, table, async |_| Ok(())).await?;
        check_count(all, table, count)?;
    }
    let mut trees = Vec::new();
    for column in ["tree_text", "tree_audio"] {
        trees.push(match text(&all.state, column) {
            Some(json) => Some(store.put_tree(json).await?),
            None => None,
        });
    }
    let state = &all.state;
    let number = |column: &str| state.get(column).and_then(Json::as_i64);
    let paused = state.get("speech_paused").and_then(Json::as_bool);
    let (Some(epoch), Some(deployed), Some(paused)) =
        (number("content_epoch"), number("deployed_at"), paused)
    else {
        return Err("export.json: the state is not complete".into());
    };
    store
        .db
        .execute(
            statement("import_state")
                .bind(text(state, "root_hash"))
                .bind(epoch)
                .bind(deployed)
                .bind(paused)
                .bind(trees[0].as_deref())
                .bind(trees[1].as_deref()),
        )
        .await?;
    Ok(())
}

fn check_count(all: &Export, table: &str, count: u64) -> Result<(), String> {
    let expected = all.rows.get(table).copied();
    if expected == Some(count) {
        return Ok(());
    }
    Err(format!(
        "{table}: the file has {count} rows, and the export counted {expected:?}"
    ))
}

/// The exported setting without `generation`, which the audio switch replaces.
fn policy_row(mut row: Object) -> Result<Object, String> {
    let config = text(&row, "config").unwrap_or_default();
    if config.contains("\"generation\"") {
        let config: SpeechConfig =
            serde_json::from_str(config).map_err(|error| format!("speech_policy: {error}"))?;
        let plain = serde_json::to_string(&config.without_generation())
            .map_err(|error| error.to_string())?;
        row.insert("config".into(), json!(plain));
    }
    Ok(row)
}

/// What [`write_speech`] made of the export.
struct Narrated {
    scripts: usize,
    /// The other voices that were taken over: key, profile, audio, marks.
    voices: BTreeSet<Vec<Option<String>>>,
}

async fn narration_of(export: &Path) -> Result<NarrationStore, String> {
    let mut texts = Vec::new();
    read_rows(export, "narration", async |row| {
        let (Some(key), Some(spoken)) = (text(&row, "key"), text(&row, "text")) else {
            return Err("narration: a row without a key or a text".into());
        };
        texts.push((key.to_owned(), spoken.to_owned()));
        Ok(())
    })
    .await?;
    Ok(NarrationStore::from_pairs(texts))
}

fn key_of(row: &Object) -> [&str; 4] {
    ["book_slug", "rendition", "lang", "rel_path"].map(|part| text(row, part).unwrap_or_default())
}

/// The script of an exported chapter.
fn exported_script(row: &Object, narration: &NarrationStore) -> Option<bodies::Packed> {
    if text(row, "file_type") != Some("markdown") {
        return None;
    }
    let [_, rendition, lang, _] = key_of(row);
    script_of(rendition, lang, text(row, "markdown")?, narration)
}

/// Write the script of each chapter, take over the finished voices, and set the
/// switch of each book. Audio counts as made from the script of now: the export
/// does not say what it was made from.
async fn write_speech(store: &SqliteStore, job: &Import<'_>) -> Result<Narrated, String> {
    let narration = narration_of(job.export).await?;
    let mut scripts = HashSet::new();
    let mut current = HashMap::new();
    let mut batch = Vec::new();
    read_rows(job.export, "chapters", async |row| {
        let Some(script) = exported_script(&row, &narration) else {
            return Ok(());
        };
        let hash = scripts::write(store.scripts(), script).await?;
        let key = key_of(&row).map(str::to_owned);
        batch.push(json!([key[0], key[1], key[2], key[3], hash]));
        let content = text(&row, "content_hash").unwrap_or_default().to_owned();
        current.insert(key, (content, hash.clone()));
        scripts.insert(hash);
        Ok(())
    })
    .await?;
    let scripted = lists(batch).into_iter();
    let scripted = scripted.map(|list| statement("import_scripts").bind(list));
    store.db.batch(scripted.collect()).await?;

    let mut rows = Vec::new();
    let mut voices = BTreeSet::new();
    read_rows(job.export, "speech_audio", async |row| {
        let key = key_of(&row).map(str::to_owned);
        // Work that was not finished is asked for again, and a voice of an older
        // text was not offered any more.
        let Some((content, script)) = current.get(&key) else {
            return Ok(());
        };
        if text(&row, "status") != Some("ready")
            || text(&row, "content_hash") != Some(content.as_str())
        {
            return Ok(());
        }
        let part = |column| text(&row, column);
        rows.push(json!([
            key[0],
            key[1],
            key[2],
            key[3],
            part("profile"),
            part("recipe"),
            script,
            part("audio_hash"),
            part("marks_hash")
        ]));
        let named = ["profile", "audio_hash", "marks_hash"].map(part);
        let named = key.iter().map(|part| Some(part.as_str())).chain(named);
        voices.insert(named.map(|part| part.map(str::to_owned)).collect());
        Ok(())
    })
    .await?;
    let mut batch: Vec<_> = lists(rows)
        .into_iter()
        .map(|list| statement("import_voices").bind(list))
        .collect();
    let known: HashSet<String> = store.book_keys().await?.into_iter().collect();
    let unknown: Vec<&str> = job
        .audio
        .iter()
        .filter(|slug| !known.contains(*slug))
        .map(String::as_str)
        .collect();
    if !unknown.is_empty() {
        return Err(format!("--audio: no book {}", unknown.join(", ")));
    }
    batch.push(statement("import_audio").bind(json!(job.audio).to_string()));
    store.db.batch(batch).await?;
    Ok(Narrated {
        scripts: scripts.len(),
        voices,
    })
}

/// Compare the scripts, voices and switches with the export.
async fn verify_speech(
    store: &SqliteStore,
    job: &Import<'_>,
    narrated: &Narrated,
) -> Result<(), String> {
    let mut problems = Problems::default();
    let narration = narration_of(job.export).await?;
    let mut stored: HashMap<Vec<String>, (Option<String>, Option<String>)> = HashMap::new();
    type Row = (
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
    );
    let rows: Vec<Row> = store.db.rows(statement("import_speech")).await?;
    for (book, rendition, lang, path, script, made) in rows {
        stored.insert(vec![book, rendition, lang, path], (script, made));
    }
    read_rows(job.export, "chapters", async |row| {
        let key: Vec<String> = key_of(&row).map(str::to_owned).to_vec();
        let script = exported_script(&row, &narration);
        let hash = script.as_ref().map(|script| script.hash.clone());
        let made = hash.clone().filter(|_| text(&row, "audio_hash").is_some());
        let name = key.join("/");
        if stored.remove(&key) != Some((hash, made)) {
            problems.0.push(format!("chapter {name}: another script"));
        }
        if let Some(script) = script
            && store.scripts().get(&script.hash).await? != script.bytes
        {
            problems
                .0
                .push(format!("script {}: other content", script.hash));
        }
        Ok(())
    })
    .await?;
    let voices: BTreeSet<Vec<Option<String>>> = store
        .speech_assets(None)
        .await?
        .into_iter()
        .map(|voice| {
            let key = [voice.book_slug, voice.rendition, voice.lang, voice.rel_path];
            let mut row: Vec<_> = key.into_iter().map(Some).collect();
            row.extend([Some(voice.profile), voice.audio_hash, voice.marks_hash]);
            row
        })
        .collect();
    if voices != narrated.voices {
        problems.0.push("the other voices: other values".into());
    }
    for slug in store.book_keys().await? {
        if store.is_audio_on(&slug).await? != job.audio.contains(&slug) {
            problems
                .0
                .push(format!("book {slug}: another audio switch"));
        }
    }
    problems.stop()
}

fn explain(error: String) -> String {
    if error.contains("FOREIGN KEY") {
        return format!(
            "{error}: a row belongs to a book or chapter that is not there; run a sync with the \
             earlier version, which removes such rows, then save /api/dag and export again"
        );
    }
    error
}

/// Compare the store with the export: every row, text and object.
async fn verify(store: &SqliteStore, export: &Path, all: &Export) -> Result<(), String> {
    let mut problems = Problems(store.db.check().await?);
    for table in &TABLES {
        let mut stored: BTreeMap<String, Vec<Value>> = store
            .db
            .values(table.select())
            .await?
            .into_iter()
            .map(|values| (table.name_of(&values), values))
            .collect();
        if table.name == "assets" {
            // Bodies, trees and packs are objects only in the new store.
            stored.retain(|_, values| {
                let own = [
                    bodies::BODY_MIME,
                    bodies::DOCUMENT_MIME,
                    bodies::TREE_MIME,
                    bodies::PACK_MIME,
                ];
                !matches!(&values[1], Value::Text(mime) if own.contains(&mime.as_str()))
            });
        }
        read_rows(export, table.name, async |mut row| {
            if table.name == "chapters" {
                let hash = match check_body(store, &row).await {
                    Ok(hash) => hash,
                    Err(problem) => {
                        problems.0.push(problem);
                        return Ok(());
                    }
                };
                row = chapter_row(row, hash);
            }
            if table.name == "speech_policy" {
                row = policy_row(row)?;
            }
            let expected = table.values(&row)?;
            let name = table.name_of(&expected);
            match stored.remove(&name) {
                Some(values) if values == expected => {}
                Some(_) => problems.0.push(format!("{name}: other values")),
                None => problems.0.push(format!("{name}: missing")),
            }
            Ok(())
        })
        .await?;
        if table.name != "chapters" || problems.0.is_empty() {
            let extra = stored.keys().map(|name| format!("{name}: not exported"));
            problems.0.extend(extra);
        }
    }
    let unregistered: Vec<(String,)> = store.db.rows(statement("import_unregistered")).await?;
    problems.0.extend(
        unregistered
            .into_iter()
            .map(|(hash,)| format!("object {hash}: referred to and not registered")),
    );
    check_objects(store, &mut problems).await?;
    check_state(store, all, &mut problems).await?;
    problems.stop()
}

/// Read the stored body of an exported chapter back, and compare it with the
/// texts and with the digests that PostgreSQL made of them. Returns its name.
async fn check_body(store: &SqliteStore, row: &Object) -> Result<Option<String>, String> {
    let key = |column| text(row, column).unwrap_or_default();
    let (book, rendition, lang, path) = (
        key("book_slug"),
        key("rendition"),
        key("lang"),
        key("rel_path"),
    );
    let say = |problem: &str| format!("chapter {book}/{rendition}/{lang}/{path}: {problem}");
    let read = store.get_chapter(book, rendition, lang, path).await;
    let read = read
        .map_err(|error| say(&error))?
        .ok_or_else(|| say("missing"))?;
    for (part, column, digest) in [
        (&read.html, "html", "html_sha256"),
        (&read.markdown, "markdown", "markdown_sha256"),
    ] {
        let made: Option<String> = part.as_ref().map(|text| {
            let digest = Sha256::digest(text.as_bytes());
            digest.iter().map(|byte| format!("{byte:02x}")).collect()
        });
        if part.as_deref() != text(row, column) || made.as_deref() != text(row, digest) {
            return Err(say(&format!("another {column}")));
        }
    }
    match body_of(row) {
        Some(body) => Ok(Some(body.pack()?.hash)),
        None => Ok(None),
    }
}

async fn check_objects(store: &SqliteStore, problems: &mut Problems) -> Result<(), String> {
    let assets: Vec<(String, String, i64)> = store.db.rows(statement("import_assets")).await?;
    let checks = stream::iter(assets).map(|(hash, mime, size)| async move {
        let bytes = store.files.get(&hash).await?;
        if bytes.len() as i64 != size {
            return Err(format!(
                "object {hash}: {} bytes instead of {size}",
                bytes.len()
            ));
        }
        if bodies::hash_of(&mime, &bytes)? != hash {
            return Err(format!("object {hash}: other content"));
        }
        Ok(())
    });
    let checks: Vec<Result<(), String>> = checks.buffer_unordered(8).collect().await;
    problems
        .0
        .extend(checks.into_iter().filter_map(Result::err));
    Ok(())
}

async fn check_state(
    store: &SqliteStore,
    all: &Export,
    problems: &mut Problems,
) -> Result<(), String> {
    let state = store.state().await?;
    let paused = store.preparation_status(None).await?["paused"].clone();
    let kept = json!({
        "root_hash": state.root_hash,
        "content_epoch": state.content_epoch,
        "deployed_at": state.deployed_at,
        "speech_paused": paused,
        "tree_text": store.get_site_tree("text").await?,
        "tree_audio": store.get_site_tree("audio").await?,
    });
    if kept != Json::Object(all.state.clone()) {
        problems.0.push("the server state: other values".into());
    }
    Ok(())
}

impl SqliteStore {
    /// What the reader wrote, for `sql/postgres/restore-reader.sql`.
    pub async fn reader_state(&self) -> Result<Json, String> {
        let progress = self.db.rows(statement("progress_all")).await?;
        let progress: Vec<super::model::ProgressEntry> = progress;
        let settings: Vec<(String, String, i64)> = self.db.rows(statement("settings")).await?;
        let library: Option<(i64, String)> = self.db.row(statement("library")).await?;
        let history: Vec<(i64, String, i64)> = self.db.rows(statement("library_history")).await?;
        let parse = |text: &str| -> Result<Json, String> {
            serde_json::from_str(text).map_err(|error| error.to_string())
        };
        let history = history
            .iter()
            .map(|(revision, snapshot, at)| {
                let snapshot = parse(snapshot)?;
                Ok(json!({"revision": revision, "snapshot": snapshot, "created_at": at}))
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(json!({
            "format": 1,
            "progress": progress,
            "settings": settings
                .iter()
                .map(|(key, value, at)| json!({"key": key, "value": value, "updated_at": at}))
                .collect::<Vec<_>>(),
            "library": library.map(|(_, snapshot)| parse(&snapshot)).transpose()?,
            "library_history": history,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An export as `export.sql` writes it, of a library of one book.
    struct Exported {
        dir: tempfile::TempDir,
        tables: BTreeMap<&'static str, Vec<Json>>,
        state: Json,
        /// The object of the audio.
        sound: String,
        /// The books whose audio is on.
        audio: Vec<String>,
    }

    fn sha256(text: &str) -> String {
        let digest = Sha256::digest(text.as_bytes());
        digest.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    fn chapter(path: &str, text: &str) -> Json {
        let html = format!("<p>{text}</p>");
        json!({
            "book_slug": "tide", "rendition": "text", "lang": "en", "rel_path": path,
            "file_type": "markdown", "content_hash": "c", "render_version": 2,
            "html": html, "markdown": text, "asset_hash": null, "audio_hash": null,
            "marks_hash": null, "audio_voice": null,
            "html_sha256": sha256(&html), "markdown_sha256": sha256(text),
        })
    }

    impl Exported {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            std::fs::create_dir(dir.path().join("objects")).unwrap();
            let audio = blake3::hash(b"sound").to_hex().to_string();
            let mut spoken = chapter("01.md", "Wörter 潮 \u{1f30a} \"quoted\"\n\tline");
            spoken["audio_hash"] = json!(audio);
            spoken["marks_hash"] = json!(audio);
            let key = |mut row: Json| {
                for (column, value) in [("book_slug", "tide"), ("rendition", "text")] {
                    row[column] = json!(value);
                }
                row["lang"] = json!("en");
                row["rel_path"] = json!("01.md");
                row["content_hash"] = json!("c");
                row
            };
            let library = json!({"revision": 2, "directories": [], "placements": {}});
            let tables = BTreeMap::from([
                (
                    "books",
                    vec![json!({
                        "slug": "tide", "label": "Tide", "description": null,
                        "tags": ["field-notes", "subject.\"sea\""], "collection": "Shore",
                        "author": null, "cover_hash": audio, "backdrop_hash": null,
                        "card_backdrop_hash": null, "default_rendition": "text",
                        "subtree_hash": "node", "created_at": 5, "updated_at": 6,
                    })],
                ),
                (
                    "renditions",
                    vec![json!({
                        "book_slug": "tide", "kind": "text", "label": "Read",
                        "default_lang": "en", "voice": null, "manifest": true, "ord": 0,
                    })],
                ),
                (
                    "editions",
                    vec![json!({
                        "book_slug": "tide", "rendition": "text", "lang": "en",
                        "label": "English", "ord": 0,
                    })],
                ),
                ("chapters", vec![spoken, chapter("02.md", "")]),
                (
                    "assets",
                    vec![json!({
                        "content_hash": audio, "mime": "audio/x-caf", "size": 5, "touched_at": 7,
                    })],
                ),
                (
                    "speech_policy",
                    vec![
                        json!({"book_slug": "", "rendition": "", "config": "{}"}),
                        json!({
                            "book_slug": "tide", "rendition": "text",
                            "config": "{\"bitrate_kbps\":128}",
                        }),
                    ],
                ),
                (
                    "audio_tasks",
                    vec![key(json!({
                        "leaf_kind": "text", "voice": "v", "status": "done", "priority": 0,
                        "attempts": 1, "error": null, "enqueued_at": 1, "started_at": 2,
                        "finished_at": 3, "automatic": true,
                    }))],
                ),
                (
                    "speech_audio",
                    vec![key(json!({
                        "profile": "p", "recipe": "r", "status": "running", "priority": 100,
                        "attempts": 1, "lease_until": 1_700_000_000_123_i64, "error": null,
                        "audio_hash": null, "marks_hash": null,
                    }))],
                ),
                (
                    "speech_preparation",
                    vec![key(json!({"profile": "p", "ready": false}))],
                ),
                (
                    "narration",
                    vec![json!({"key": "k", "kind": "table", "lang": "en", "text": "Two rows"})],
                ),
                (
                    "progress",
                    vec![
                        json!({"path": "tide/01.md", "scroll": "0.1234567890123456", "updated_at": 9}),
                        json!({"path": "tide/02.md", "scroll": "1", "updated_at": 8}),
                    ],
                ),
                (
                    "settings",
                    vec![json!({"key": "rate", "value": "1.5", "updated_at": 4})],
                ),
                (
                    "library_state",
                    vec![json!({"id": 1, "revision": 2, "snapshot": library.to_string()})],
                ),
                (
                    "library_history",
                    vec![json!({
                        "revision": 1, "created_at": 11,
                        "snapshot": "{\"revision\": 1, \"directories\": [], \"placements\": {}}",
                    })],
                ),
            ]);
            let state = json!({
                "root_hash": "root", "content_epoch": 7, "deployed_at": 12,
                "speech_paused": true, "tree_text": "[{\"slug\":\"tide\"}]", "tree_audio": null,
            });
            let exported = Self {
                dir,
                tables,
                state,
                sound: audio,
                audio: vec!["tide".into()],
            };
            exported.object(&exported.sound, b"sound");
            exported
        }

        fn object(&self, key: &str, bytes: &[u8]) {
            std::fs::write(self.dir.path().join("objects").join(key), bytes).unwrap();
        }

        async fn import(&self) -> Result<Imported, String> {
            let counts: HashMap<_, _> = self
                .tables
                .iter()
                .map(|(name, rows)| (name, rows.len()))
                .collect();
            for (name, rows) in &self.tables {
                let lines: String = rows.iter().map(|row| format!("{row}\n")).collect();
                std::fs::write(self.dir.path().join(format!("{name}.jsonl")), lines).unwrap();
            }
            let export = json!({"format": 1, "state": self.state, "rows": counts});
            std::fs::write(self.dir.path().join("export.json"), export.to_string()).unwrap();
            import(&Import {
                store: &self.dir.path().join("store"),
                export: self.dir.path(),
                objects: None,
                audio: &self.audio,
            })
            .await
        }

        fn is_named(&self) -> bool {
            self.dir.path().join("store").join(DATABASE).exists()
        }

        /// Import, expect a refusal, and return the reason.
        async fn refused(&self) -> String {
            let reason = self.import().await.err().expect("a refusal");
            // The next attempt uses the same names, so nothing may still be open.
            let log = self.dir.path().join("store/liveview.db.import-wal");
            let closed = !log.exists() || reason.contains("is running");
            assert!(closed, "the unfinished store is still open: {reason}");
            assert!(!self.is_named());
            reason
        }
    }

    #[tokio::test]
    async fn an_import_keeps_every_value() {
        let exported = Exported::new();
        let tail = format!("{}.tail.x", exported.sound);
        exported.object(&tail, b"end");
        exported.object("unknown", b"?");
        let imported = exported.import().await.unwrap();
        assert!(!exported.is_named(), "not before it is finished");
        let summary = imported.finish().await.unwrap();
        assert!(
            summary.contains("1 derivatives; left out 1 files"),
            "{summary}"
        );
        assert!(exported.is_named());

        let store = SqliteStore::open(&exported.dir.path().join("store"))
            .await
            .unwrap();
        let root = store.manifest_root().await.unwrap();
        assert_eq!(root.as_deref(), Some("root.8"));
        let book = store.list_books().await.unwrap().remove(0);
        assert_eq!(book.tags, ["field-notes", "subject.\"sea\""]);
        assert_eq!((book.created_at, book.updated_at), (5, 6));
        let row = store.get_chapter("tide", "text", "en", "02.md").await;
        let row = row.unwrap().unwrap();
        assert_eq!(
            (row.html.as_deref(), row.markdown.as_deref()),
            (Some("<p></p>"), Some(""))
        );
        let progress = store.progress_for_book("tide").await.unwrap();
        assert_eq!(progress[0].scroll, 0.123_456_789_012_345_6);
        assert_eq!(store.library_get().await.unwrap().revision, 2);
        assert_eq!(store.files().get(&tail).await.unwrap(), b"end");
        let policy = store.speech_config("tide", "text").await.unwrap();
        assert_ne!(policy, Default::default());

        // A second import does not touch the store that is there.
        let refused = exported.import().await.err().unwrap();
        assert!(refused.contains("exists already"), "{refused}");
    }

    #[tokio::test]
    async fn any_difference_stops_the_import() {
        let mut exported = Exported::new();
        exported.object(&exported.sound, b"noise");
        assert!(exported.refused().await.contains("other content"));

        // The copy of the last attempt is not trusted.
        exported.object(&exported.sound, b"sound");
        exported.import().await.unwrap().abandon().await;

        let text = exported.tables.get_mut("chapters").unwrap()[0]["markdown"].take();
        exported.tables.get_mut("chapters").unwrap()[0]["markdown"] = json!("changed on the way");
        assert!(exported.refused().await.contains("another markdown"));
        exported.tables.get_mut("chapters").unwrap()[0]["markdown"] = text;

        exported.tables.get_mut("chapters").unwrap()[0]["audio_hash"] = json!("lost");
        assert!(exported.refused().await.contains("object lost: referred"));
        let audio = json!(exported.sound);
        exported.tables.get_mut("chapters").unwrap()[0]["audio_hash"] = audio;

        // Also when an earlier attempt has copied it.
        std::fs::remove_file(exported.dir.path().join("objects").join(&exported.sound)).unwrap();
        assert!(exported.refused().await.contains(&exported.sound));
        exported.object(&exported.sound, b"sound");

        exported.audio.push("unknown".into());
        let reason = exported.refused().await;
        assert!(reason.contains("--audio: no book unknown"), "{reason}");
        exported.audio.pop();
        // The store of the failed attempts does not get in the way.
        exported.import().await.unwrap().finish().await.unwrap();
        assert!(exported.is_named());
    }

    #[tokio::test]
    async fn an_import_writes_scripts_voices_switches_and_packs() {
        let table = "| a | b |\n|---|---|\n| 1 | 2 |\n";
        let units = crate::content::spoken::spoken_units(table);
        let key = crate::content::speakable::narration_keys(&units, "en").remove(0);
        let mut exported = Exported::new();
        let tables = &mut exported.tables;
        tables
            .get_mut("chapters")
            .unwrap()
            .push(chapter("03.md", table));
        tables.get_mut("narration").unwrap()[0]["key"] = json!(key);
        let voices = tables.get_mut("speech_audio").unwrap();
        for (path, content) in [("01.md", "c"), ("02.md", "c"), ("03.md", "older")] {
            let mut voice = voices[0].clone();
            voice["rel_path"] = json!(path);
            voice["profile"] = json!("finished");
            voice["status"] = json!("ready");
            voice["content_hash"] = json!(content);
            voice["audio_hash"] = json!(exported.sound);
            voice["marks_hash"] = json!(exported.sound);
            voices.push(voice);
        }
        let policy = json!("{\"generation\":\"all\",\"bitrate_kbps\":128}");
        tables.get_mut("speech_policy").unwrap()[1]["config"] = policy;
        let mut second = tables["books"][0].clone();
        second["slug"] = json!("ebb");
        tables.get_mut("books").unwrap().push(second);

        let imported = exported.import().await.unwrap();
        let store = imported.store();
        let row = async |path: &str| {
            let row = store.get_chapter("tide", "text", "en", path).await;
            row.unwrap().unwrap()
        };
        let texts = store.speech_script(&row("03.md").await).await.unwrap();
        assert_eq!(texts, ["Two rows"]);
        assert_eq!(row("02.md").await.speech_hash, None, "it says nothing");
        // Only the voice of a text as it is now, and only a finished one.
        let voices = store.speech_assets(None).await.unwrap();
        assert_eq!(voices.len(), 1);
        assert_eq!(
            (&*voices[0].rel_path, &*voices[0].profile),
            ("01.md", "finished")
        );
        assert!(store.audio_on("tide").await.unwrap());
        assert!(!store.audio_on("ebb").await.unwrap());
        // The audio of 01.md is there, and nothing else was asked for.
        assert_eq!(store.queue_missing(None).await.unwrap(), 1);
        let config = store.speech_config("tide", "text").await.unwrap();
        assert_eq!(config.options.generation, None);
        assert_eq!(config.options.bitrate_kbps, Some(128));
        assert!(store.book_pack("tide").await.unwrap().is_some());
        assert!(store.book_pack("ebb").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_retry_takes_derivatives_from_the_source() {
        let exported = Exported::new();
        let [changed, gone] = ["x", "y"].map(|tag| format!("{}.tail.{tag}", exported.sound));
        exported.object(&changed, b"first");
        exported.object(&gone, b"first");
        exported.import().await.unwrap();
        exported.object(&changed, b"second");
        std::fs::remove_file(exported.dir.path().join("objects").join(&gone)).unwrap();
        let imported = exported.import().await.unwrap();
        let files = imported.store().files();
        assert_eq!(files.get(&changed).await.unwrap(), b"second");
        assert_eq!(files.size(&gone).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_second_import_does_not_disturb_the_first() {
        let exported = Exported::new();
        let first = exported.import().await.unwrap();
        assert!(exported.refused().await.contains("another import"));
        first.finish().await.unwrap();
        let store = SqliteStore::open(&exported.dir.path().join("store")).await;
        assert_eq!(store.unwrap().list_books().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_chapter_without_its_text_columns_is_refused() {
        for column in TEXTS {
            let mut exported = Exported::new();
            let row = &mut exported.tables.get_mut("chapters").unwrap()[0];
            row.as_object_mut().unwrap().remove(column);
            assert!(exported.refused().await.contains(column));
            // Without the text and its digest nothing else would notice.
            let row = &mut exported.tables.get_mut("chapters").unwrap()[0];
            for column in TEXTS {
                row.as_object_mut().unwrap().remove(column);
            }
            assert!(exported.refused().await.contains("without a usable"));
        }
    }

    #[tokio::test]
    async fn a_file_with_fewer_rows_than_were_counted_is_refused() {
        let exported = Exported::new();
        exported.import().await.unwrap();
        let path = exported.dir.path();
        std::fs::write(path.join("progress.jsonl"), "").unwrap();
        let refused = import(&Import {
            store: &path.join("store"),
            export: path,
            objects: None,
            audio: &[],
        })
        .await;
        assert!(refused.err().unwrap().contains("the file has 0 rows"));
    }

    #[tokio::test]
    async fn the_reader_state_has_what_the_reader_wrote() {
        let exported = Exported::new();
        let imported = exported.import().await.unwrap();
        let state = imported.store().reader_state().await.unwrap();
        assert_eq!(state["progress"][0]["path"], "tide/01.md");
        assert_eq!(state["progress"][0]["scroll"], 0.123_456_789_012_345_6);
        assert_eq!(state["settings"][0]["value"], "1.5");
        assert_eq!(state["library"]["revision"], 2);
        assert_eq!(state["library_history"][0]["created_at"], 11);
    }
}
