use super::*;
use crate::store::bodies;

/// `GET /api/tasks` — the audio-generation rollup (per-book + a NULL-slug global
/// row) the Sync sheet renders: `{done, total, failed, pending}` per book.
pub(crate) async fn api_tasks(State(state): State<SharedState>) -> impl IntoResponse {
    match state.store.audio_rollup().await {
        Ok(rows) => Json(rows).into_response(),
        Err(e) => {
            tracing::warn!(error = %e, "audio task rollup failed");
            (StatusCode::INTERNAL_SERVER_ERROR, "rollup").into_response()
        }
    }
}

/// `GET /api/blob/<content_hash>` — an immutable content-addressed blob (audio,
/// marks, image bytes) from the object store, for the SW's offline cache. `immutable` ⇒
/// the SW caches forever, never revalidates; Range supports audio seeking.
pub(crate) async fn api_blob(
    State(state): State<SharedState>,
    axum::extract::Path(hash): axum::extract::Path<String>,
    Query(query): Query<BodyQuery>,
    headers: axum::http::HeaderMap,
) -> impl IntoResponse {
    // The bytes are content-addressed, but the MIME type comes from the asset
    // row. A store error is a 503; a missing row (the object is written before
    // its row) serves generic bytes with a short, revalidating cache so a wrong
    // content type is never pinned as `immutable`.
    let (mime, cache_control) = match state.store.get_asset(&hash).await {
        Ok(Some(a)) => (a.mime, "private, max-age=31536000, immutable"),
        Ok(None) => ("application/octet-stream".to_string(), "no-cache"),
        Err(error) => return store_unavailable("get_asset", error),
    };
    // Text is stored as gzip. The client gets it unpacked, and those are the
    // bytes that name a body.
    if mime == bodies::DOCUMENT_MIME && query.body.as_deref() != Some("2") {
        return (StatusCode::NOT_FOUND, "blob not found").into_response();
    }
    if matches!(
        mime.as_str(),
        bodies::BODY_MIME | bodies::DOCUMENT_MIME | bodies::TREE_MIME | bodies::PACK_MIME
    ) {
        let kind = if mime == bodies::PACK_MIME {
            packs::LINES
        } else {
            "application/json"
        };
        return match state.obj.get(&hash).await {
            Ok(bytes) => packs::gzip_response(bytes.into(), kind, cache_control, None),
            Err(_) => (StatusCode::NOT_FOUND, "blob not found").into_response(),
        };
    }
    stored_blob_response(&state, &hash, &headers, &mime, cache_control)
        .await
        .unwrap_or_else(|_| (StatusCode::NOT_FOUND, "blob not found").into_response())
}

#[derive(Default, serde::Deserialize)]
pub(crate) struct BodyQuery {
    body: Option<String>,
}

impl BodyQuery {
    // Keep capability-specific ETags and cached DAGs apart. With no pilot
    // books the old root is also the complete answer for a capable client.
    async fn root(&self, state: &AppState) -> Result<(String, bool), String> {
        let mut root = state.store.manifest_root().await?.unwrap_or_default();
        let enabled = self.body.as_deref() == Some("2") && state.store.has_documents().await?;
        if enabled {
            root.push_str(".v2");
        }
        Ok((root, enabled))
    }
}

type Documents = HashMap<String, serde_json::Value>;

async fn documents(state: &AppState, book: Option<&str>) -> Result<Documents, String> {
    let mut pages = Documents::new();
    for row in state.store.document_resources(book).await? {
        let path = format!(
            "{}/{}/{}/{}",
            row.book_slug, row.rendition, row.lang, row.rel_path
        );
        let page = pages
            .entry(path)
            .or_insert_with(|| serde_json::json!({"v":2,"resources":[]}));
        let url = format!("/api/blob/{}", row.hash);
        if row.name == "body" {
            page["hash"] = row.hash.into();
            page["bytes"] = row.bytes.into();
            page["url"] = format!("{url}?body=2").into();
        } else if row.name == "blocks" {
            page["blocks"] = serde_json::json!({
                "hash":row.hash,"bytes":row.bytes,"url":format!("{url}?body=2")
            });
        } else if let Some(name) = row.name.strip_prefix("recording:") {
            let recording = &mut page["recording"];
            let part = if let Some(ms) = name.strip_prefix("bundle:") {
                recording["duration_ms"] = ms.parse::<u64>().map_err(|e| e.to_string())?.into();
                "bundle"
            } else {
                "sound"
            };
            recording[part] = serde_json::json!({
                "hash":row.hash, "bytes":row.bytes, "mime":row.mime, "url":url
            });
        } else {
            page["resources"]
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({
                    "name": row.name,"hash":row.hash,"bytes":row.bytes,"mime":row.mime,"url":url
                }));
        }
    }
    Ok(pages)
}

/// `GET /api/manifest/<slug>` — one book's content-addressed chapters (audio +
/// assets) with blob sizes + audio-task status (the SW's Lane-B prefetch index +
/// the per-chapter readiness signal). Text/HTML is Lane A, not here.
pub(crate) async fn api_manifest_book(
    State(state): State<SharedState>,
    axum::extract::Path(slug): axum::extract::Path<String>,
    Query(query): Query<BodyQuery>,
) -> impl IntoResponse {
    let chapters = match state.store.manifest_chapters(&slug).await {
        Ok(value) => value,
        Err(error) => return store_unavailable("manifest_chapters", error),
    };
    let mut arr: Vec<_> = chapters
        .iter()
        .map(|c| {
            serde_json::json!({
                "id": format!("{}/{}/{}", c.rendition, c.lang, c.rel_path),
                // TEXT content-addressing: the source hash (+ file type) so the
                // client caches /api/file by hash and refetches only on change.
                "content_hash": c.content_hash,
                "file_type": c.file_type,
                "audio": {
                    "status": c.status,
                    "hash": c.audio_hash,
                    "marks_hash": c.marks_hash,
                    "bytes": c.audio_size,
                    "mime": c.audio_mime,
                },
                "asset": c.asset_hash.as_ref().map(|h| serde_json::json!({
                    "hash": h, "bytes": c.asset_size,
                })),
            })
        })
        .collect();
    if query.body.as_deref() == Some("2") {
        let mut pages = match documents(&state, Some(&slug)).await {
            Ok(value) => value,
            Err(error) => return store_unavailable("documents", error),
        };
        for entry in &mut arr {
            if let Some(page) = pages.remove(&format!("{slug}/{}", entry["id"].as_str().unwrap())) {
                entry["document"] = page;
            }
        }
    }
    Json(serde_json::json!({ "slug": slug, "chapters": arr })).into_response()
}

/// Version of the manifest wire format behind `/api/root` and `/api/dag`.
pub(crate) const MANIFEST_PROTOCOL_VERSION: u32 = 1;

pub(crate) fn manifest_etag(root: &str) -> String {
    format!("\"{root}\"")
}

pub(crate) fn manifest_not_modified(headers: &HeaderMap, root: &str) -> bool {
    !root.is_empty()
        && headers
            .get(header::IF_NONE_MATCH)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| {
                value.split(',').any(|candidate| {
                    let candidate = candidate.trim();
                    candidate == "*"
                        || candidate
                            .strip_prefix("W/")
                            .unwrap_or(candidate)
                            .trim_matches('"')
                            == root
                })
            })
}

pub(crate) fn manifest_json_response(root: &str, body: axum::body::Bytes) -> Response {
    let mut response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CACHE_CONTROL, "no-cache");
    if !root.is_empty() {
        response = response.header(header::ETAG, manifest_etag(root));
    }
    response
        .body(Body::from(body))
        .expect("valid manifest response")
}

pub(crate) fn manifest_not_modified_response(root: &str) -> Response {
    Response::builder()
        .status(StatusCode::NOT_MODIFIED)
        .header(header::CACHE_CONTROL, "no-cache")
        .header(header::ETAG, manifest_etag(root))
        .body(Body::empty())
        .expect("valid manifest response")
}

/// `GET /api/root` — just the Merkle deploy root, the CHEAPEST possible "did
/// anything change?" probe. The offline client compares this against its cached
/// manifest's root: if equal, the whole tree is unchanged → reuse everything,
/// skip the full `/api/dag` fetch + the per-resource rescan. One hash, no work.
pub(crate) async fn api_root(
    State(state): State<SharedState>,
    Query(query): Query<BodyQuery>,
    headers: HeaderMap,
) -> Response {
    let (root, _) = match query.root(&state).await {
        Ok(value) => value,
        Err(error) => return store_unavailable("manifest_root", error),
    };
    if manifest_not_modified(&headers, &root) {
        return manifest_not_modified_response(&root);
    }
    let body = axum::body::Bytes::from(
        serde_json::json!({
            "protocol_version": MANIFEST_PROTOCOL_VERSION,
            "root": root,
        })
        .to_string(),
    );
    manifest_json_response(&root, body)
}

/// `GET /api/dag` — the WHOLE-corpus manifest the lv-sync client mirrors: the
/// deploy root + every resource (artwork / text / units / spoken / audio / marks / asset)
/// as `{ path, hash, kind, bytes, url }`. `hash` is the content address (cache
/// key); `url` is where to fetch it; `bytes` drives the byte-weighted offline %.
/// One round-trip → the client has the full content-addressed index.
pub(crate) async fn api_dag(
    State(state): State<SharedState>,
    Query(query): Query<BodyQuery>,
    headers: HeaderMap,
) -> Response {
    let (root, enabled) = match query.root(&state).await {
        Ok(value) => value,
        Err(error) => return store_unavailable("manifest_root", error),
    };
    if manifest_not_modified(&headers, &root) {
        return manifest_not_modified_response(&root);
    }

    let mut cache = state.dag_cache[usize::from(enabled)].lock().await;
    if let Some(cached) = cache.as_ref().filter(|cached| cached.root == root) {
        return manifest_json_response(&root, cached.body.clone());
    }
    let mut pages = if enabled {
        match documents(&state, None).await {
            Ok(value) => value,
            Err(error) => return store_unavailable("documents", error),
        }
    } else {
        Documents::new()
    };
    let chapters = match state.store.dag_chapters().await {
        Ok(value) => value,
        Err(error) => return store_unavailable("dag_chapters", error),
    };
    let artwork = match state.store.dag_artwork().await {
        Ok(value) => value,
        Err(error) => return store_unavailable("dag_artwork", error),
    };
    let mut resources: Vec<serde_json::Value> = Vec::new();
    let speech_assets = match state.store.speech_assets(None).await {
        Ok(value) => value,
        Err(error) => return store_unavailable("speech_assets", error),
    };
    for asset in speech_assets.iter().filter(|a| a.status == "ready") {
        // Older bundles strip fragments when indexing default audio. A separate
        // synthetic path also protects those installed readers from collisions.
        let doc = format!(
            "{}/{}/{}/@speech/{}/{}",
            asset.book_slug, asset.rendition, asset.lang, asset.profile, asset.rel_path
        );
        for (kind, hash, bytes) in [
            ("audio", &asset.audio_hash, asset.audio_size),
            ("marks", &asset.marks_hash, asset.marks_size),
        ] {
            if let Some(hash) = hash {
                resources.push(serde_json::json!({"path":format!("{doc}#{kind}@{}",asset.profile),"hash":hash,"kind":kind,"bytes":bytes.unwrap_or(0),"url":format!("/api/blob/{hash}")}));
            }
        }
    }
    let slugs: std::collections::BTreeSet<_> =
        chapters.iter().map(|c| c.book_slug.as_str()).collect();
    match list_resources(&state, &root, slugs).await {
        Ok(lists) => resources.extend(lists.iter().map(ListResource::resource)),
        Err(error) => return store_unavailable("list addresses", error),
    }
    for book in &artwork {
        if let Some(hash) = &book.cover_hash {
            resources.push(artwork_resource(
                &book.book_slug,
                "cover",
                hash,
                book.cover_size.unwrap_or(0),
            ));
        }
        if let Some(hash) = &book.backdrop_hash {
            resources.push(artwork_resource(
                &book.book_slug,
                "backdrop",
                hash,
                book.backdrop_size.unwrap_or(0),
            ));
        }
        if let Some(hash) = &book.card_backdrop_hash {
            resources.push(artwork_resource(
                &book.book_slug,
                "card-backdrop",
                hash,
                book.card_backdrop_size.unwrap_or(0),
            ));
        }
    }
    // `<stem>.spoken.md` overlays by edition, so a text chapter's transcript
    // address can fold in the overlay `/api/spoken` actually narrates.
    let overlays: HashMap<(&str, &str, &str), &str> = chapters
        .iter()
        .filter(|c| RenditionKind::Text.is(&c.rendition) && c.rel_path.ends_with(".spoken.md"))
        .map(|c| {
            (
                (c.book_slug.as_str(), c.lang.as_str(), c.rel_path.as_str()),
                c.content_hash.as_str(),
            )
        })
        .collect();
    for c in &chapters {
        let doc = format!("{}/{}/{}/{}", c.book_slug, c.rendition, c.lang, c.rel_path);
        // Wire path /api/file expects `<slug>/<rel_path>` + lang/rendition query.
        // Values are percent-encoded so `&`, `+`, `#`, `%`, spaces and non-ASCII
        // in a rel_path survive the handlers' form-urlencoded query decoding.
        let q = format!(
            "path={}&lang={}&rendition={}",
            encode_query_value(&format!("{}/{}", c.book_slug, c.rel_path)),
            encode_query_value(&c.lang),
            encode_query_value(&c.rendition)
        );
        if c.file_type == "markdown" || c.file_type == "html" {
            let script = |lang: &str| {
                let stem = c.rel_path.strip_suffix(".md")?;
                let path = format!("{stem}.spoken.md");
                let of_text = RenditionKind::Text.is(&c.rendition);
                let found = overlays.get(&(c.book_slug.as_str(), lang, path.as_str()));
                found.copied().filter(|_| of_text)
            };
            let default = || {
                let lang = c.default_lang.as_deref()?;
                Some(Script::Default(lang, script(lang)?))
            };
            let named = script(&c.lang).map(Script::Own).or_else(default);
            let hashes = content::answers::names(&c.content_hash, c.render_version, named);
            if let Some(mut page) = pages.remove(&doc) {
                page["path"] = doc.clone().into();
                page["kind"] = "text".into();
                // Keep the legacy path usable during a download and after a reader rollback.
                page["legacy"] = serde_json::json!({
                    "hash":hashes.text,"bytes":c.html_bytes.unwrap_or(0),"url":format!("/api/file?{q}")
                });
                resources.push(page);
            } else {
                resources.push(serde_json::json!({
                    "path": doc, "hash": hashes.text, "kind": "text",
                    "bytes": c.html_bytes.unwrap_or(0), "url": format!("/api/file?{q}"),
                }));
            }
            // Only markdown is read along; the endpoints refuse the rest.
            if c.file_type == "markdown" {
                // Read-along extras, keyed off content_hash so they're stable per
                // source; tiny, so bytes=0 (audio dominates the % anyway).
                //
                // `spoken` (the sentence transcript) backs the read-along for BOTH the
                // text read-aloud AND the AUDIOBOOK page, so cache it for EVERY
                // rendition. It was text-only before — so navigating offline to an
                // un-played audiobook chapter left /api/spoken?rendition=audio uncached
                // (504) and the AudiobookPlayer showed a blank skeleton forever. The
                // native text-sync pulls every non-audio dag resource, so listing it
                // here is all it takes to make the transcript available offline.
                resources.push(serde_json::json!({
                    "path": format!("{doc}#spoken"), "hash": hashes.spoken,
                    "kind": "spoken", "bytes": 0, "url": format!("/api/spoken?{q}"),
                }));
                // `units` (word-level tap-to-seek) is a text-read-aloud feature only.
                if RenditionKind::Text.is(&c.rendition) {
                    resources.push(serde_json::json!({
                        "path": format!("{doc}#units"), "hash": hashes.units,
                        "kind": "units", "bytes": 0, "url": format!("/api/units?{q}"),
                    }));
                }
            }
        }
        if let Some(h) = &c.audio_hash {
            // Canonical CAF makes the manifest hash, stored object, served bytes,
            // native cache key, and integrity identity the SAME value.
            resources.push(serde_json::json!({
                "path": format!("{doc}#audio"), "hash": h, "kind": "audio",
                "bytes": c.audio_size.unwrap_or(0),
                "url": format!("/api/audio?{q}"),
            }));
        }
        if let Some(h) = &c.marks_hash {
            resources.push(serde_json::json!({
                "path": format!("{doc}#marks"), "hash": h, "kind": "marks",
                "bytes": c.marks_size.unwrap_or(0), "url": format!("/api/blob/{h}"),
            }));
        }
        if let Some(h) = &c.asset_hash {
            resources.push(serde_json::json!({
                "path": format!("{doc}#asset"), "hash": h, "kind": "asset",
                "bytes": c.asset_size.unwrap_or(0), "url": format!("/api/blob/{h}"),
            }));
        }
    }
    let body = axum::body::Bytes::from(
        serde_json::json!({
            "protocol_version": MANIFEST_PROTOCOL_VERSION,
            "root": root,
            "resources": resources,
        })
        .to_string(),
    );
    *cache = Some(CachedJson {
        root: root.clone(),
        body: body.clone(),
    });
    manifest_json_response(&root, body)
}

/// Bump when the server builds a list differently from the same rows, so that
/// devices fetch it again.
const LIST_FORMAT: u32 = 1;

/// The address of a list: it changes with what the list says and with nothing
/// else, so a device keeps the lists of every book an update did not touch.
fn list_hash(url: &str, content: &serde_json::Value) -> String {
    let named = serde_json::json!([LIST_FORMAT, url, content]).to_string();
    format!("list-{}", blake3::hash(named.as_bytes()).to_hex())
}

/// A list of the manifest: where it is, and what it is made from.
pub(crate) struct ListResource {
    pub(crate) url: String,
    pub(crate) hash: String,
    source: ListSource,
}

enum ListSource {
    Shelf,
    Tree(&'static str),
    Contents {
        site: Arc<Vec<serde_json::Value>>,
        speech: Arc<serde_json::Value>,
        slug: String,
        rendition: &'static str,
    },
    Speech(Arc<serde_json::Value>),
    /// A preview only names its lists.
    Unknown,
}

impl ListResource {
    fn resource(&self) -> serde_json::Value {
        let Self { url, hash, .. } = self;
        serde_json::json!({"path": url, "hash": hash, "kind": "list", "bytes": 0, "url": url})
    }

    /// What its URL answers.
    pub(crate) async fn body(&self, state: &AppState) -> Result<String, String> {
        let text = |value: serde_json::Result<String>| value.map_err(|error| error.to_string());
        match &self.source {
            ListSource::Shelf => text(serde_json::to_string(&reading::books(
                &*state.catalog.read().await,
            ))),
            ListSource::Tree(rendition) => reading::tree_text(state, rendition).await,
            ListSource::Contents {
                site,
                speech,
                slug,
                rendition,
            } => text(serde_json::to_string(
                &contents::contents_of(state, site, speech, slug, rendition).await,
            )),
            ListSource::Speech(speech) => text(serde_json::to_string(speech)),
            ListSource::Unknown => Err(format!("{} has no deployed version", self.url)),
        }
    }
}

/// The lists without which a downloaded book cannot be found or opened offline:
/// the shelf, the chapter trees, and each book's contents and voices. The URLs
/// are exactly the ones the reader asks for.
pub(crate) async fn list_resources(
    state: &AppState,
    root: &str,
    slugs: std::collections::BTreeSet<&str>,
) -> Result<Vec<ListResource>, String> {
    let contents_url = |slug: &str, rendition: &str| {
        format!(
            "/api/contents/{}?rendition={rendition}",
            encode_query_value(slug)
        )
    };
    let speech_url = |slug: &str| format!("/api/speech/{}", encode_query_value(slug));
    // A filesystem preview has no deploy root, so nothing announces a change: an
    // address would pin the first copy of the shelf and the trees in the replica.
    if root.is_empty() {
        return Ok(slugs
            .into_iter()
            .flat_map(|slug| {
                [
                    contents_url(slug, "text"),
                    contents_url(slug, "audio"),
                    speech_url(slug),
                ]
            })
            .map(|url| ListResource {
                hash: format!(":{url}"),
                url,
                source: ListSource::Unknown,
            })
            .collect());
    }
    // The shelf is served from memory, and the notification of a deploy may still
    // be under way. An address must never announce more than the server serves.
    state.reload_catalog().await?;
    let shelf = serde_json::to_value(reading::books(&*state.catalog.read().await))
        .map_err(|e| e.to_string())?;

    let text = Arc::new(contents::site_tree(state, "text").await?);
    let audio = Arc::new(contents::site_tree(state, "audio").await?);
    let mut lists = Vec::new();
    for slug in slugs {
        let speech = Arc::new(speech_api::speech_book(state, slug).await?);
        for (rendition, site) in [("text", &text), ("audio", &audio)] {
            let outline = contents::outline(site, &speech, slug, rendition);
            let url = contents_url(slug, rendition);
            lists.push(ListResource {
                hash: list_hash(&url, &serde_json::json!(outline)),
                url,
                source: ListSource::Contents {
                    site: Arc::clone(site),
                    speech: Arc::clone(&speech),
                    slug: slug.to_owned(),
                    rendition,
                },
            });
        }
        let url = speech_url(slug);
        lists.push(ListResource {
            hash: list_hash(&url, &speech),
            url,
            source: ListSource::Speech(speech),
        });
    }
    let (text, audio) = (serde_json::json!(*text), serde_json::json!(*audio));
    for (url, content, source) in [
        ("/api/books", &shelf, ListSource::Shelf),
        ("/api/tree", &text, ListSource::Tree("text")),
        ("/api/tree?rendition=text", &text, ListSource::Tree("text")),
        (
            "/api/tree?rendition=audio",
            &audio,
            ListSource::Tree("audio"),
        ),
    ] {
        lists.push(ListResource {
            url: url.to_owned(),
            hash: list_hash(url, content),
            source,
        });
    }
    Ok(lists)
}

pub(crate) fn artwork_resource(
    slug: &str,
    kind: &str,
    hash: &str,
    bytes: i64,
) -> serde_json::Value {
    serde_json::json!({
        "path": format!("{slug}/@{kind}"),
        "hash": hash,
        "kind": kind,
        "bytes": bytes.max(0),
        "url": format!("/api/{kind}?book={}", encode_query_value(slug)),
    })
}

/// Percent-encode one query-string value for the `/api/*` handlers, whose
/// `Query` extractor decodes `application/x-www-form-urlencoded`. Unreserved
/// characters and `/` stay literal so ordinary chapter URLs are byte-identical
/// to the historical unencoded form; everything else (including `+`, which the
/// form decoder would read as a space) is encoded as UTF-8 `%XX`.
pub(crate) fn encode_query_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'/') {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// `GET /api/sizes` — PRECOMPUTED download totals (per-book + global), keyed by
/// the deploy root, so the Downloads UI gets a TINY response instead of fetching
/// + parsing the ~4 MB `/api/dag` just to sum sizes. Same byte accounting as the
///
/// dag (canonical audio uses its exact object size). The client caches this by `root` and
/// re-fetches only when the root changes; the per-device CACHED progress is the
/// client's own index — this endpoint is the denominator, not the numerator.
pub(crate) async fn api_sizes(
    State(state): State<SharedState>,
    Query(query): Query<BodyQuery>,
    headers: HeaderMap,
) -> Response {
    let (root, enabled) = match query.root(&state).await {
        Ok(value) => value,
        Err(error) => return store_unavailable("manifest_root", error),
    };
    if manifest_not_modified(&headers, &root) {
        return manifest_not_modified_response(&root);
    }

    let mut cache = state.sizes_cache[usize::from(enabled)].lock().await;
    if let Some(cached) = cache.as_ref().filter(|cached| cached.root == root) {
        return manifest_json_response(&root, cached.body.clone());
    }
    let chapters = match state.store.dag_chapters().await {
        Ok(value) => value,
        Err(error) => return store_unavailable("dag_chapters", error),
    };
    #[derive(Default)]
    struct Agg {
        audio_bytes: i64,
        audio_count: i64,
        text_bytes: i64,
        text_count: i64,
    }
    let mut books: std::collections::BTreeMap<String, Agg> = std::collections::BTreeMap::new();
    let mut total = Agg::default();
    let mut published = std::collections::HashSet::new();
    if enabled {
        let rows = match state.store.document_resources(None).await {
            Ok(rows) => rows,
            Err(error) => return store_unavailable("documents", error),
        };
        // Count each download once globally and once per book that uses it.
        let mut all = std::collections::HashSet::new();
        let mut within = std::collections::HashSet::new();
        for row in rows {
            if row.name == "blocks" {
                continue;
            }
            let e = books.entry(row.book_slug.clone()).or_default();
            if row.name == "body" {
                published.insert((row.book_slug.clone(), row.rendition, row.lang, row.rel_path));
            }
            let add = |agg: &mut Agg| {
                if row.name.starts_with("recording:") {
                    agg.audio_bytes += row.bytes;
                    agg.audio_count += 1;
                } else {
                    agg.text_bytes += row.bytes;
                }
            };
            if all.insert(row.hash.clone()) {
                add(&mut total);
            }
            if within.insert((row.book_slug, row.hash)) {
                add(e);
            }
        }
    }
    for c in &chapters {
        let e = books.entry(c.book_slug.clone()).or_default();
        if c.file_type == "markdown" || c.file_type == "html" {
            let new = enabled
                && published.contains(&(
                    c.book_slug.clone(),
                    c.rendition.clone(),
                    c.lang.clone(),
                    c.rel_path.clone(),
                ));
            let b = if new { 0 } else { c.html_bytes.unwrap_or(0) };
            e.text_bytes += b;
            e.text_count += 1;
            total.text_bytes += b;
            total.text_count += 1;
        }
        if c.audio_hash.is_some() {
            let b = c.audio_size.unwrap_or(0);
            e.audio_bytes += b;
            e.audio_count += 1;
            total.audio_bytes += b;
            total.audio_count += 1;
        }
    }
    let speech_assets = match state.store.speech_assets(None).await {
        Ok(value) => value,
        Err(error) => return store_unavailable("speech_assets", error),
    };
    for asset in speech_assets.iter().filter(|a| a.status == "ready") {
        let bytes = asset.audio_size.unwrap_or(0);
        let entry = books.entry(asset.book_slug.clone()).or_default();
        entry.audio_bytes += bytes;
        entry.audio_count += 1;
        total.audio_bytes += bytes;
        total.audio_count += 1;
    }
    let books_json: Vec<serde_json::Value> = books
        .into_iter()
        .map(|(slug, a)| {
            serde_json::json!({
                "slug": slug,
                "audio_bytes": a.audio_bytes, "audio_count": a.audio_count,
                "text_bytes": a.text_bytes, "text_count": a.text_count,
            })
        })
        .collect();
    let body = axum::body::Bytes::from(
        serde_json::json!({
            "protocol_version": MANIFEST_PROTOCOL_VERSION,
            "root": root,
            "audio_bytes": total.audio_bytes, "audio_count": total.audio_count,
            "text_bytes": total.text_bytes, "text_count": total.text_count,
            "books": books_json,
        })
        .to_string(),
    );
    *cache = Some(CachedJson {
        root: root.clone(),
        body: body.clone(),
    });
    manifest_json_response(&root, body)
}
