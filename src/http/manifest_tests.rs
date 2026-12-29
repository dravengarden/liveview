//! The address of a list in `/api/dag` follows what the list says. An update of
//! one book must not make every device drop the lists of all the others.

use super::tests::{app, body_bytes, get, state_over};
use super::*;
use crate::server::catalog::Catalog;
use crate::speech::SpeechPolicy;
use crate::store::content::ContentStore;
use crate::store::fs::FsStore;
use crate::store::model::{
    AssetRecord, AudioBake, AudioRollup, BookRecord, DagArtwork, DagChapter, EditionRecord,
    ManifestChapter, RenditionRecord,
};
use crate::store::speech::{SpeechAsset, SpeechSource};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

const VOICE: &str = "en-US-AriaNeural";

struct Chapter {
    file_type: &'static str,
    title: &'static str,
    source: &'static str,
    audio: Option<&'static str>,
    task: Option<&'static str>,
}

/// Made-up books by slug, each with one chapter.
struct Library {
    root: &'static str,
    books: BTreeMap<&'static str, Chapter>,
    policy: SpeechPolicy,
    /// The database promises no row order.
    reversed: bool,
}

struct LibraryStore(Mutex<Library>);

impl LibraryStore {
    fn sources(&self, slug: &str) -> Vec<SpeechSource> {
        let library = self.0.lock().unwrap();
        let Some(chapter) = library.books.get(slug) else {
            return Vec::new();
        };
        let mut rows: Vec<_> = ["01.md", "02.md"]
            .into_iter()
            .map(|rel_path| SpeechSource {
                silent: false,
                rendition: "text".into(),
                lang: "en".into(),
                rel_path: rel_path.into(),
                marks_mime: None,
                audio_voice: chapter.audio.map(|_| VOICE.into()),
                audio_hash: chapter.audio.map(Into::into),
                marks_hash: chapter.audio.map(|hash| format!("{hash}-marks")),
                audio_size: chapter.audio.map(|_| 10),
                job_status: chapter.task.map(Into::into),
            })
            .collect();
        if library.reversed {
            rows.reverse();
        }
        rows
    }
}

#[async_trait::async_trait]
impl ContentStore for LibraryStore {
    async fn speech_policy(&self, _: &str, _: &str) -> Result<SpeechPolicy, String> {
        Ok(self.0.lock().unwrap().policy.clone())
    }
    async fn speech_sources(&self, book: &str) -> Result<Vec<SpeechSource>, String> {
        Ok(self.sources(book))
    }
    async fn speech_assets(&self, _: Option<&str>) -> Result<Vec<SpeechAsset>, String> {
        Ok(Vec::new())
    }
    async fn list_books(&self) -> Result<Vec<BookRecord>, String> {
        let library = self.0.lock().unwrap();
        Ok(library
            .books
            .keys()
            .map(|slug| BookRecord {
                slug: (*slug).into(),
                label: (*slug).into(),
                description: None,
                tags: Vec::new(),
                collection: None,
                author: None,
                cover_hash: None,
                backdrop_hash: None,
                card_backdrop_hash: None,
                default_rendition: "text".into(),
                created_at: 0,
                updated_at: 0,
            })
            .collect())
    }
    async fn list_renditions(&self, _: &str) -> Result<Vec<RenditionRecord>, String> {
        Ok(vec![RenditionRecord {
            kind: "text".into(),
            label: "Text".into(),
            default_lang: "en".into(),
            voice: Some(VOICE.into()),
            manifest: true,
            ord: 0,
        }])
    }
    async fn list_editions(&self, _: &str, _: &str) -> Result<Vec<EditionRecord>, String> {
        Ok(Vec::new())
    }
    async fn get_chapter(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: &str,
    ) -> Result<Option<ChapterRecord>, String> {
        Ok(None)
    }
    async fn get_asset(&self, _: &str) -> Result<Option<AssetRecord>, String> {
        Ok(None)
    }
    async fn upsert_asset(&self, _: &str, _: &str, _: i64) -> Result<(), String> {
        Ok(())
    }
    async fn get_site_tree(&self, rendition: &str) -> Result<Option<String>, String> {
        let library = self.0.lock().unwrap();
        Ok((rendition == "text").then(|| {
            let books: Vec<_> = library
                .books
                .iter()
                .map(|(slug, chapter)| {
                    serde_json::json!({"path": slug, "name": slug, "children": [
                        {"path": format!("{slug}/01.md"), "name": chapter.title},
                    ]})
                })
                .collect();
            serde_json::json!(books).to_string()
        }))
    }
    async fn set_chapter_audio(&self, _: &AudioBake<'_>) -> Result<bool, String> {
        Ok(false)
    }
    async fn progress_for_book(&self, _: &str) -> Result<Vec<ProgressEntry>, String> {
        Ok(Vec::new())
    }
    async fn progress_recent_per_rendition(&self) -> Result<Vec<ProgressEntry>, String> {
        Ok(Vec::new())
    }
    async fn progress_upsert(&self, _: &str, _: f64, _: Option<i64>) -> Result<bool, String> {
        Ok(false)
    }
    async fn settings_all(&self) -> Result<Vec<(String, String)>, String> {
        Ok(Vec::new())
    }
    async fn settings_set(&self, _: &str, _: &str, _: Option<i64>) -> Result<bool, String> {
        Ok(false)
    }
    async fn audio_rollup(&self) -> Result<Vec<AudioRollup>, String> {
        Ok(Vec::new())
    }
    async fn manifest_root(&self) -> Result<Option<String>, String> {
        let root = self.0.lock().unwrap().root;
        Ok((!root.is_empty()).then(|| root.to_string()))
    }
    async fn manifest_chapters(&self, _: &str) -> Result<Vec<ManifestChapter>, String> {
        Ok(Vec::new())
    }
    async fn dag_chapters(&self) -> Result<Vec<DagChapter>, String> {
        let library = self.0.lock().unwrap();
        Ok(library
            .books
            .iter()
            .map(|(slug, chapter)| DagChapter {
                default_lang: None,
                book_slug: (*slug).into(),
                rendition: "text".into(),
                lang: "en".into(),
                rel_path: "01.md".into(),
                content_hash: chapter.source.into(),
                render_version: 1,
                file_type: chapter.file_type.into(),
                html_bytes: Some(1),
                audio_hash: None,
                audio_size: None,
                marks_hash: None,
                marks_size: None,
                marks_mime: None,
                asset_hash: None,
                asset_size: None,
            })
            .collect())
    }
    async fn dag_artwork(&self) -> Result<Vec<DagArtwork>, String> {
        Ok(Vec::new())
    }
}

fn speech_defaults(speed_percent: u16) -> SpeechPolicy {
    let global = serde_json::json!({"default_voice": VOICE, "speed_percent": speed_percent});
    SpeechPolicy {
        global: serde_json::from_value(global).unwrap(),
        ..Default::default()
    }
}

fn library(root: &'static str) -> Library {
    let chapter = |title, source| Chapter {
        file_type: "markdown",
        title,
        source,
        audio: None,
        task: None,
    };
    Library {
        root,
        books: BTreeMap::from([
            ("harbour", chapter("The first tide", "tide")),
            ("lantern", chapter("The lamp", "lamp")),
        ]),
        policy: speech_defaults(100),
        reversed: false,
    }
}

/// The manifest hash of every list, by URL.
type Lists = BTreeMap<String, String>;

struct Server {
    store: Arc<LibraryStore>,
    app: Router,
}

impl Server {
    fn new(root: &'static str) -> Self {
        let store = Arc::new(LibraryStore(Mutex::new(library(root))));
        let blobs = Arc::new(FsStore::new(Vec::new()));
        let app = app(state_over(store.clone(), blobs, Catalog::default(), None));
        Self { store, app }
    }

    async fn json(&self, uri: &str) -> serde_json::Value {
        let response = get(&self.app, uri, &[]).await;
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        serde_json::from_slice(&body_bytes(response).await).unwrap()
    }

    async fn lists(&self) -> Lists {
        let manifest = self.json("/api/dag").await;
        manifest["resources"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["kind"] == "list")
            .map(|r| {
                let text = |key: &str| r[key].as_str().unwrap().to_string();
                (text("url"), text("hash"))
            })
            .collect()
    }

    /// The URLs of the lists whose address `change` moves.
    async fn moved(&self, change: impl FnOnce(&mut Library)) -> Vec<String> {
        let before = self.lists().await;
        {
            let mut library = self.store.0.lock().unwrap();
            library.root = if library.root == "root-1" {
                "root-2"
            } else {
                "root-1"
            };
            change(&mut library);
        }
        let after = self.lists().await;
        assert_eq!(
            before.keys().collect::<Vec<_>>(),
            after.keys().collect::<Vec<_>>()
        );
        after
            .into_iter()
            .filter(|(url, hash)| before[url] != *hash)
            .map(|(url, _)| url)
            .collect()
    }
}

#[tokio::test]
async fn a_new_root_alone_moves_no_list_address() {
    let server = Server::new("root-1");
    let lists = server.lists().await;
    assert_eq!(lists.len(), 10, "{lists:?}");
    let distinct: std::collections::BTreeSet<_> = lists.values().collect();
    assert_eq!(distinct.len(), lists.len(), "one address for each list");
    assert_eq!(server.moved(|_| ()).await, Vec::<String>::new());
    let reversed = server.moved(|library| library.reversed = true).await;
    assert_eq!(reversed, Vec::<String>::new());
}

#[tokio::test]
async fn a_changed_book_moves_its_own_lists_and_the_shared_ones() {
    let server = Server::new("root-1");
    let renamed = server
        .moved(|library| library.books.get_mut("harbour").unwrap().title = "Ebb")
        .await;
    assert_eq!(
        renamed,
        [
            "/api/contents/harbour?rendition=text",
            "/api/tree",
            "/api/tree?rendition=text"
        ]
    );
    for (audio, task) in [(None, Some("queued")), (Some("tide-audio"), None)] {
        let narrated = server
            .moved(|library| {
                let chapter = library.books.get_mut("harbour").unwrap();
                (chapter.audio, chapter.task) = (audio, task);
            })
            .await;
        assert_eq!(
            narrated,
            [
                "/api/contents/harbour?rendition=text",
                "/api/speech/harbour"
            ]
        );
    }
}

#[tokio::test]
async fn a_changed_speech_default_moves_every_voice_list() {
    let server = Server::new("root-1");
    let moved = server
        .moved(|library| {
            library.policy = speech_defaults(120);
        })
        .await;
    assert_eq!(
        moved,
        [
            "/api/contents/harbour?rendition=text",
            "/api/contents/lantern?rendition=text",
            "/api/speech/harbour",
            "/api/speech/lantern"
        ]
    );
}

#[tokio::test]
async fn the_shelf_is_served_as_new_as_its_address() {
    let server = Server::new("root-1");
    server.lists().await;
    let before = server.lists().await["/api/books"].clone();
    {
        // A deploy whose notification has not arrived.
        let mut library = server.store.0.lock().unwrap();
        library.root = "root-2";
        library.books.remove("lantern");
    }
    assert_ne!(server.lists().await["/api/books"], before);
    let shelf = server.json("/api/books").await;
    assert_eq!(shelf.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn without_a_deploy_root_the_shelf_and_the_trees_have_no_address() {
    let server = Server::new("");
    let lists = server.lists().await;
    assert_eq!(
        lists.keys().collect::<Vec<_>>(),
        [
            "/api/contents/harbour?rendition=audio",
            "/api/contents/harbour?rendition=text",
            "/api/contents/lantern?rendition=audio",
            "/api/contents/lantern?rendition=text",
            "/api/speech/harbour",
            "/api/speech/lantern"
        ]
    );
    for (url, hash) in lists {
        assert_eq!(hash, format!(":{url}"));
    }
}

#[tokio::test]
async fn an_html_chapter_is_listed_without_a_transcript_or_units() {
    let server = Server::new("root-1");
    {
        let mut library = server.store.0.lock().unwrap();
        library.books.get_mut("harbour").unwrap().file_type = "html";
    }
    let manifest = server.json("/api/dag").await;
    let listed = |slug: &str| -> Vec<String> {
        let resources = manifest["resources"].as_array().unwrap().iter();
        resources
            .filter(|r| r["path"].as_str().unwrap().starts_with(&format!("{slug}/")))
            .map(|r| r["kind"].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(listed("harbour"), ["text"]);
    assert_eq!(listed("lantern"), ["text", "spoken", "units"]);
}

/// The queries behind the manifest, on the store of a server.
mod on_a_real_store {
    use super::*;
    use crate::store::model::ChapterRecord;
    use crate::store::publish::Changes;
    use crate::store::testing::{Fixture, chapter};

    /// The addresses of all resources, by path.
    async fn addresses(app: &Router) -> BTreeMap<String, String> {
        let response = get(app, "/api/dag", &[]).await;
        assert_eq!(response.status(), StatusCode::OK);
        let manifest: serde_json::Value =
            serde_json::from_slice(&body_bytes(response).await).unwrap();
        let text = |r: &serde_json::Value, key: &str| r[key].as_str().unwrap().to_string();
        manifest["resources"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (text(r, "path"), text(r, "hash")))
            .collect()
    }

    #[tokio::test]
    async fn the_manifest_names_what_the_store_has() {
        let store = Fixture::new().await;
        store.book("tide").await;
        store.chapter(&chapter("tide", "01.md", "a", "one")).await;
        let table = ChapterRecord {
            file_type: "html".into(),
            ..chapter("tide", "table.html", "table", "table")
        };
        store.chapter(&table).await;

        let blobs = Arc::new(store.files().clone());
        let content = Arc::new(store.reopen().await);
        let app = app(state_over(content, blobs, Catalog::default(), None));
        let first = addresses(&app).await;
        assert_eq!(
            first.keys().map(String::as_str).collect::<Vec<_>>(),
            [
                "/api/books",
                "/api/contents/tide?rendition=audio",
                "/api/contents/tide?rendition=text",
                "/api/speech/tide",
                "/api/tree",
                "/api/tree?rendition=audio",
                "/api/tree?rendition=text",
                "tide/text/en/01.md",
                "tide/text/en/01.md#spoken",
                "tide/text/en/01.md#units",
                "tide/text/en/table.html",
            ]
        );
        for path in first.keys().filter(|path| path.starts_with("/api/")) {
            assert_eq!(
                get(&app, path, &[]).await.status(),
                StatusCode::OK,
                "{path}"
            );
        }

        // Another deploy, which changes one chapter's words and no list.
        store.chapter(&chapter("tide", "01.md", "b", "two")).await;
        let second = addresses(&app).await;
        let moved: Vec<_> = second
            .iter()
            .filter(|(path, hash)| first.get(*path) != Some(*hash))
            .map(|(path, _)| path.as_str())
            .collect();
        assert_eq!(
            moved,
            [
                "tide/text/en/01.md",
                "tide/text/en/01.md#spoken",
                "tide/text/en/01.md#units",
            ]
        );
    }

    fn inflated(bytes: &[u8]) -> String {
        let mut text = String::new();
        let mut gzip = flate2::read::GzDecoder::new(bytes);
        std::io::Read::read_to_string(&mut gzip, &mut text).unwrap();
        text
    }

    /// The lines of a pack, by address. Each carries the digest of its body.
    async fn pack(app: &Router, url: &str) -> BTreeMap<String, String> {
        let response = get(app, url, &[]).await;
        assert_eq!(response.status(), StatusCode::OK, "{url}");
        let headers = response.headers().clone();
        assert_eq!(headers[header::CONTENT_ENCODING], "gzip");
        assert_eq!(headers[header::CACHE_CONTROL], "private, no-cache");
        let lines = inflated(&body_bytes(response).await);
        let etag = headers[header::ETAG].to_str().unwrap();
        let known = get(app, url, &[(header::IF_NONE_MATCH, etag)]).await;
        assert_eq!(known.status(), StatusCode::NOT_MODIFIED);
        lines
            .lines()
            .map(|line| {
                let line: serde_json::Value = serde_json::from_str(line).unwrap();
                let part = |name: &str| line[name].as_str().unwrap().to_owned();
                let digest = blake3::hash(part("body").as_bytes()).to_string();
                assert_eq!(part("digest"), digest);
                (part("hash"), part("body"))
            })
            .collect()
    }

    #[tokio::test]
    async fn packs_carry_what_the_single_addresses_answer() {
        let store = Fixture::new().await;
        store.book("tide").await;
        store
            .chapter(&chapter("tide", "01.md", "a", "One & \"two\". Three."))
            .await;
        store.chapter(&chapter("tide", "02.md", "b", "two")).await;
        let script = chapter("tide", "02.spoken.md", "c", "A script.");
        store.chapter(&script).await;
        // A translation borrows the script.
        store
            .apply(Changes {
                editions: vec![("tide".into(), "text".into(), "de".into(), "de".into(), 1)],
                ..Default::default()
            })
            .await;
        let mut german = chapter("tide", "02.md", "d", "zwei");
        german.lang = "de".into();
        store.chapter(&german).await;
        let marks = store.put_blob(b"[ ]".to_vec(), "application/json").await;
        let (audio, marks) = (
            store.put_blob(vec![1], "audio/x-caf").await.unwrap(),
            marks.unwrap(),
        );
        store.queue_missing(None).await.unwrap();
        let job = store.claim_job(false).await.unwrap().unwrap();
        assert!(store.finish_job(&job, &audio, &marks).await.unwrap());
        store.pack_books().await;

        let blobs = Arc::new(store.files().clone());
        let content = Arc::new(store.reopen().await);
        let app = app(state_over(content, blobs, Catalog::default(), None));
        let response = get(&app, "/api/dag", &[]).await;
        let manifest: serde_json::Value =
            serde_json::from_slice(&body_bytes(response).await).unwrap();
        let mut packed = pack(&app, "/api/pack").await;
        assert!(packed.keys().all(|hash| hash.starts_with("list-")));
        packed.extend(pack(&app, "/api/pack/tide").await);
        let mut borrowed = false;
        let mut kinds = std::collections::BTreeSet::new();
        for resource in manifest["resources"].as_array().unwrap() {
            let part = |name: &str| resource[name].as_str().unwrap();
            if part("kind") == "audio" {
                continue;
            }
            kinds.insert(part("kind").to_owned());
            borrowed |= part("hash") == "d:spoken:en:c";
            let single = get(&app, part("url"), &[]).await;
            let single = String::from_utf8(body_bytes(single).await).unwrap();
            assert_eq!(
                packed.remove(part("hash")).as_ref(),
                Some(&single),
                "{}",
                part("url")
            );
        }
        assert!(borrowed, "the address names the script that is read");
        assert!(packed.is_empty(), "nothing that the manifest does not list");
        let all = ["list", "marks", "spoken", "text", "units"];
        assert!(kinds.iter().eq(all.iter()));
        assert_eq!(
            get(&app, "/api/pack/none", &[]).await.status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn a_stored_text_is_served_as_the_bytes_that_name_it() {
        let store = Fixture::new().await;
        store.book("tide").await;
        store.chapter(&chapter("tide", "01.md", "a", "one")).await;
        let body = store.chapter_states().await.unwrap().remove(0).body_hash;
        let body = body.unwrap();
        let blobs = Arc::new(store.files().clone());
        let content = Arc::new(store.reopen().await);
        let app = app(state_over(content, blobs, Catalog::default(), None));
        let response = get(&app, &format!("/api/blob/{body}"), &[]).await;
        let headers = response.headers().clone();
        assert_eq!(headers[header::CONTENT_ENCODING], "gzip");
        assert_eq!(headers[header::CONTENT_TYPE], "application/json");
        assert_eq!(
            headers[header::CACHE_CONTROL],
            "private, max-age=31536000, immutable"
        );
        let text = inflated(&body_bytes(response).await);
        assert_eq!(blake3::hash(text.as_bytes()).to_string(), body);
    }

    #[tokio::test]
    async fn the_audio_of_a_book_is_switched() {
        let store = Fixture::new().await;
        store.book("tide").await;
        for path in ["01.md", "02.md", "03.md"] {
            store.chapter(&chapter("tide", path, path, path)).await;
        }
        store.chapter(&chapter("tide", "04.md", "h", "---\n")).await;
        store.queue_missing(None).await.unwrap();
        let job = store.claim_job(false).await.unwrap().unwrap();
        let audio = store.put_blob(vec![1], "audio/x-caf").await.unwrap();
        assert!(store.finish_job(&job, &audio, &audio).await.unwrap());
        let catalog = Catalog::load(&*store).await.unwrap();
        let blobs = Arc::new(store.files().clone());
        let content = Arc::new(store.reopen().await);
        let app = app(state_over(content, blobs, catalog, None));
        let put = async |url: &str, body: &str| {
            let request = axum::http::Request::put(url)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_owned()))
                .unwrap();
            let response = tower::ServiceExt::oneshot(app.clone(), request).await;
            response.unwrap().status()
        };
        let voices = async || -> serde_json::Value {
            let response = get(&app, "/api/speech/tide", &[]).await;
            serde_json::from_slice(&body_bytes(response).await).unwrap()
        };
        let status = async |path: &str| {
            let url = format!("/api/audio?path=tide/{path}&lang=en&rendition=text");
            get(&app, &url, &[]).await.status()
        };
        let before = addresses(&app).await;
        assert_eq!(voices().await["audio_on"], true);
        assert_eq!(voices().await["speech_engine"], false);
        // A chapter in which nothing is spoken counts for nobody.
        let chapters = voices().await["chapters"].as_array().unwrap().clone();
        let silent = chapters.iter().map(|chapter| chapter["silent"] == true);
        assert_eq!(silent.collect::<Vec<_>>(), [false, false, false, true]);
        // Without settings no voice is named, and the chapters say it themselves.
        let told = |n: usize| chapters[n]["status"].as_str();
        assert_eq!(chapters[0]["voices"], serde_json::json!([]));
        assert_eq!(told(0), Some("ready"));
        assert_eq!((told(1), told(3)), (Some("queued"), None));
        assert_eq!(
            put("/api/audio/tide", r#"{"on":false}"#).await,
            StatusCode::NO_CONTENT
        );
        assert_eq!(voices().await["audio_on"], false);
        let after = addresses(&app).await;
        assert_ne!(before["/api/speech/tide"], after["/api/speech/tide"]);
        // What is there plays, and nothing else is made for a request.
        assert_eq!(status("01.md").await, StatusCode::OK);
        assert_eq!(status("02.md").await, StatusCode::NOT_FOUND);
        assert_eq!(store.queue_missing(None).await.unwrap(), 0);
        // Installed readers use the setting that was there before the switch.
        for (generation, on) in [("all", true), ("on_demand", false)] {
            let setting = format!(r#"{{"speech":{{"generation":"{generation}"}}}}"#);
            assert!(put("/api/speech/tide", &setting).await.is_success());
            let lists = voices().await;
            assert_eq!(lists["audio_on"], on);
            assert_eq!(lists["policies"]["text"]["book"]["generation"], generation);
        }
        let first = r#"{"on":true,"first":"text/en/03.md"}"#;
        let late = r#"{"on":false,"ts":1000}"#;
        assert_eq!(put("/api/audio/tide", first).await, StatusCode::NO_CONTENT);
        assert_eq!(put("/api/audio/tide", late).await, StatusCode::NO_CONTENT);
        assert_eq!(voices().await["audio_on"], true);
        let job = store.claim_job(true).await.unwrap().unwrap();
        assert_eq!(job.rel_path, "03.md");
        assert_eq!(put("/api/audio/none", first).await, StatusCode::NOT_FOUND);
    }
}
