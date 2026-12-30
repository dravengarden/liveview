//! Optional second representation of text. The old body remains the source of
//! narration, packs and answers for clients without the new capability.
use super::*;
use crate::content::document::body::{self, Resource, Resources};
use crate::content::document::{Pool, Request};
use crate::store::{bodies, db::statement};
use futures_util::{StreamExt, stream};
use std::sync::{Arc, OnceLock};

type Index = BTreeMap<String, String>;

#[derive(sqlx::FromRow)]
struct Stored {
    book_slug: String,
    rendition: String,
    lang: String,
    rel_path: String,
    content_hash: String,
    #[sqlx(json)]
    resources: Index,
    missing: bool,
    recording_missing: bool,
}

#[derive(Default)]
pub(super) struct Publication {
    pub(super) rendered: usize,
    pub(super) failures: BTreeMap<String, Vec<String>>,
    pub(super) retained: BTreeMap<String, String>,
    before: HashMap<String, Stored>,
    pub(super) after: HashMap<String, Index>,
}

impl Publication {
    pub(super) fn previous_recording(
        &self,
        path: &str,
    ) -> Result<Option<recordings::Pair>, String> {
        let Some(old) = self.before.get(path) else {
            return Ok(None);
        };
        if old.recording_missing {
            return Err("missing recording registration".into());
        }
        let sound = old.resources.get("recording:sound");
        let bundle = old
            .resources
            .iter()
            .find_map(|(name, hash)| Some((name.strip_prefix("recording:bundle:")?, hash)));
        match (sound, bundle) {
            (None, None) => Ok(None),
            (Some(sound), Some((duration, bundle))) => Ok(Some(recordings::Pair {
                sound: sound.clone(),
                bundle: bundle.clone(),
                duration_ms: duration.parse().map_err(|_| "invalid recording duration")?,
            })),
            _ => Err("incomplete recording reference".into()),
        }
    }

    pub(super) fn apply(&self, leaves: &BTreeMap<String, Leaf<'_>>, changes: &mut Changes) {
        // Replacing the legacy chapter resets its extra references.
        let replaced: HashSet<_> = changes
            .chapters
            .iter()
            .map(|row| leaf_path(&row.book_slug, &row.rendition, &row.lang, &row.rel_path))
            .collect();
        for (path, leaf) in leaves {
            let old = self.before.get(path).map(|s| &s.resources);
            let new = self.after.get(path);
            if old != new || (new.is_some() && replaced.contains(path)) {
                changes
                    .documents
                    .push((leaf.key(), new.cloned().unwrap_or_default()));
            }
        }
    }
}

fn image(file: &SourceFile) -> Result<Resource, String> {
    let resource = Resource::image(&file.rel, &file.path)?;
    if resource.hash != file.content_hash {
        return Err(format!("{} changed while publishing", file.path.display()));
    }
    Ok(resource)
}

struct Picture<'a> {
    file: &'a SourceFile,
    measured: OnceLock<Result<Resource, String>>,
}

type Pictures<'a> = BTreeMap<&'a str, Picture<'a>>;

struct Task<'a> {
    book: &'a str,
    file: &'a SourceFile,
    lang: &'a str,
    path: String,
    images: Arc<Pictures<'a>>,
}

enum Failure {
    Document(String),
    Store(String),
}

impl From<String> for Failure {
    fn from(error: String) -> Self {
        Self::Store(error)
    }
}

impl Task<'_> {
    fn picture(&self, name: &str) -> Option<&Picture<'_>> {
        let mut path = Path::new(&self.file.rel).parent()?.to_path_buf();
        for part in name.split('/') {
            match part {
                ".." => {
                    if !path.pop() {
                        return None;
                    }
                }
                "." | "" => (),
                _ => path.push(part),
            }
        }
        self.images.get(path.to_str()?)
    }

    async fn current(
        &self,
        store: &SqliteStore,
        old: &Stored,
        runtime: &Resources,
        repair: bool,
    ) -> Result<bool, String> {
        if old.missing
            || old.content_hash != self.file.content_hash
            || ["body", "blocks", "client.js", "style.css"]
                .iter()
                .any(|name| !old.resources.contains_key(*name))
        {
            return Ok(false);
        }
        for (name, hash) in &old.resources {
            // Optional audio is checked independently, even during repair.
            if name.starts_with("recording:") {
                continue;
            }
            if name != "body" && name != "blocks" {
                let resource = match name.strip_prefix("image:") {
                    Some(path) => self.picture(path).map(|p| &p.file.content_hash),
                    None if name == "client.js" && runtime[body::INTERACTIVE].hash == *hash => {
                        Some(hash)
                    }
                    None => runtime.get(name).map(|r| &r.hash),
                };
                if resource != Some(hash) {
                    return Ok(false);
                }
            }
            if repair && store.files().size(hash).await?.is_none() {
                return Ok(false);
            }
        }
        Ok(true)
    }

    async fn render(
        &self,
        pool: &Pool,
        runtime: &Resources,
        store: &SqliteStore,
    ) -> Result<Index, Failure> {
        let path = &self.file.path;
        let source =
            String::from_utf8(read(path)?).map_err(|e| format!("{}: {e}", path.display()))?;
        if blake3::hash(source.as_bytes()).to_hex().as_str() != self.file.content_hash {
            return Err(format!("{} changed during the sync", path.display()).into());
        }
        let request = || Request {
            source: &source,
            lang: self.lang,
            files: None,
        };
        let page = pool
            .render(path, request())
            .await
            .map_err(Failure::Document)?;
        let encoded = body::encode(pool, path, request(), &page, runtime, |name| {
            let picture = self.picture(name).ok_or("missing image")?;
            picture.measured.get_or_init(|| image(picture.file)).clone()
        })
        .await
        .map_err(|e| Failure::Document(format!("{}:{e}", path.display())))?;
        let mut index = encoded.index;
        let (body, blocks) = tokio::task::spawn_blocking(move || {
            (
                bodies::pack_document(&encoded.body),
                bodies::pack_document(&encoded.blocks),
            )
        })
        .await
        .map_err(|e| e.to_string())?;
        for (name, packed) in [("body", body?), ("blocks", blocks?)] {
            index.insert(
                name.into(),
                store.put_packed(packed, bodies::DOCUMENT_MIME).await?,
            );
        }
        Ok(index)
    }
}

pub(super) async fn prepare(
    store: &SqliteStore,
    resolved: &Resolved,
    cfg: &SyncCfg,
    corpus: &Corpus,
) -> Result<Publication, String> {
    let mut publication = Publication::default();
    for row in store
        .db()
        .rows::<Stored>(statement("document_states"))
        .await?
    {
        publication.before.insert(
            leaf_path(&row.book_slug, &row.rendition, &row.lang, &row.rel_path),
            row,
        );
    }
    if cfg.body_v2.is_empty() {
        return Ok(publication);
    }
    for slug in &cfg.body_v2 {
        if !resolved.books.iter().any(|book| book.slug == *slug) {
            return Err(format!("unknown --body-v2 book {slug}"));
        }
    }
    let (runtime, bundle) = body::runtime()?;
    let mut pending = Vec::new();
    for book in resolved
        .books
        .iter()
        .filter(|book| cfg.body_v2.contains(&book.slug))
    {
        for rendition in book
            .renditions
            .iter()
            .filter(|r| r.kind == RenditionKind::Text)
        {
            let files =
                |lang: &str| &corpus.files[&(book.slug.clone(), "text".into(), lang.into())];

            for edition in &rendition.editions {
                let sources = files(&edition.lang);
                let defaults = if edition.lang == rendition.default_lang {
                    &[][..]
                } else {
                    files(&rendition.default_lang).as_slice()
                };
                let visible: Arc<Pictures> = Arc::new(
                    defaults
                        .iter()
                        .chain(sources)
                        .filter(|file| file.file_type == FileType::Image)
                        .map(|file| {
                            (
                                file.rel.as_str(),
                                Picture {
                                    file,
                                    measured: OnceLock::new(),
                                },
                            )
                        })
                        .collect(),
                );
                for file in sources.iter().filter(|f| f.file_type == FileType::Markdown) {
                    let path = leaf_path(&book.slug, "text", &edition.lang, &file.rel);
                    let task = Task {
                        file,
                        lang: &edition.lang,
                        path,
                        book: &book.slug,
                        images: Arc::clone(&visible),
                    };
                    if let Some(old) = publication.before.get(&task.path)
                        && task.current(store, old, &runtime, cfg.repair).await?
                    {
                        publication.after.insert(task.path, old.resources.clone());
                    } else {
                        pending.push(task);
                    }
                }
            }
        }
    }
    publication.rendered = pending.len();
    let pool = Pool::new(8);
    let mut error = None;
    {
        let mut pages = stream::iter(&pending)
            .map(|task| async {
                task.render(&pool, &runtime, store)
                    .await
                    .map(|index| (&task.path, index))
                    .map_err(|e| (task.book, e))
            })
            .buffer_unordered(24);
        while let Some(result) = pages.next().await {
            match result {
                Ok((path, index)) => {
                    publication.after.insert(path.clone(), index);
                }
                Err((book, Failure::Document(e))) => {
                    publication
                        .failures
                        .entry(book.to_owned())
                        .or_default()
                        .push(e);
                }
                Err((_, Failure::Store(e))) => {
                    error = Some(e);
                    break;
                }
            }
        }
    }
    pool.shutdown().await;
    if let Some(e) = error {
        return Err(e);
    }
    // Register only selected dependencies. Touching every variant on every
    // sync would keep a removed viewer in backups beyond the collection grace.
    for (name, resource) in &runtime {
        let key = if name == body::INTERACTIVE {
            "client.js"
        } else {
            name
        };
        if publication
            .after
            .values()
            .any(|index| index.get(key) == Some(&resource.hash))
        {
            store
                .put_blob(bundle[name].as_bytes().to_vec(), &resource.mime)
                .await?;
        }
    }
    Ok(publication)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::Config, store::content::ContentStore};
    use std::fs;

    #[tokio::test]
    async fn only_retained_views_pin_the_interactive_client() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let manifest = root.join("liveview.toml");
        fs::write(
            &manifest,
            "[[book]]\nlabel = \"Lab\"\nslug = \"lab\"\nsource = \"content\"\n",
        )
        .unwrap();
        fs::create_dir(root.join("content")).unwrap();
        let plain = "# Notes\n\nThe literal data-component=\"interactive-view@1\" is text.";
        let file = root.join("content/page.md");
        fs::write(&file, plain).unwrap();
        let cfg = SyncCfg {
            narration_dir: None,
            body_v2: HashSet::from(["lab".into()]),
            store: root.join("store"),
            tts_voice: None,
            text_audio: false,
            render_version: 1,
            repair: false,
            new_book_audio: true,
            no_audio: true,
        };
        let store = SqliteStore::open(&cfg.store).await.unwrap();
        let resolved = Config::load(&manifest).unwrap().resolve(root).unwrap();
        let sync = async || run(&resolved, &cfg).await.unwrap();
        let index = async || {
            store
                .document_resources(Some("lab"))
                .await
                .unwrap()
                .into_iter()
                .map(|r| (r.name, r.hash))
                .collect::<Index>()
        };
        let backup = async || {
            let refs: Vec<(String, String, String)> =
                sqlx::query_as(include_str!("../../store/sql/export-references.sql"))
                    .fetch_all(store.db().pool())
                    .await
                    .unwrap();
            assert!(refs.iter().all(|(_, _, mime)| mime != "MISSING"));
            refs.into_iter()
                .map(|(_, hash, _)| hash)
                .collect::<HashSet<_>>()
        };
        let (runtime, _) = body::runtime().unwrap();
        let viewer = &runtime[body::INTERACTIVE].hash;
        let first = sync().await;
        let original = index().await;
        assert_eq!(original["client.js"], runtime["client.js"].hash);
        assert!(!backup().await.contains(viewer));

        let table = r#"# Notes

~~~interactive-view
{"interactiveView":1,"data":{"items":{"columns":{"n":"number"},"values":[{"n":2}]}},"view":[{"block":"table","data":"items"}]}
~~~"#;
        fs::write(&file, table).unwrap();
        let added = sync().await;
        assert_eq!(added.rendered, 1);
        assert_ne!(first.root, added.root);
        let kept = index().await;
        assert_eq!(kept["client.js"], *viewer);
        assert_eq!(
            kept.keys().collect::<Vec<_>>(),
            original.keys().collect::<Vec<_>>()
        );
        assert_ne!(kept["body"], original["body"]);
        assert!(backup().await.contains(viewer));
        assert!(store.files().size(viewer).await.unwrap().is_some());
        assert_eq!(sync().await.rendered, 0);

        fs::write(&file, table.replace("\"n\":2", "\"n\":3")).unwrap();
        assert_eq!(sync().await.rendered, 1);
        let edited = index().await;
        assert_ne!(kept["body"], edited["body"]);
        assert_eq!(edited["client.js"], *viewer);

        let converted = table.replace(
            r#""block":"table""#,
            r#""block":"chart","title":"Count","mark":{"chart":"bar","x":{"column":"n"},"y":[{"column":"n"}]}"#,
        );
        fs::write(&file, converted).unwrap();
        assert_eq!(sync().await.rendered, 1);
        let native = index().await;
        assert_eq!(native["client.js"], original["client.js"]);
        assert_ne!(native["body"], edited["body"]);
        assert_ne!(native["body"], original["body"]);

        fs::write(&file, plain).unwrap();
        assert_eq!(sync().await.rendered, 1);
        assert_eq!(index().await, original);
        sqlx::raw_sql("UPDATE assets SET touched_at=0")
            .execute(store.db().pool())
            .await
            .unwrap();
        assert_eq!(sync().await.rendered, 0);
        assert!(!backup().await.contains(viewer));
        assert!(store.files().size(viewer).await.unwrap().is_none());
    }
}
