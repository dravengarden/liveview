//! Many resources in one answer, for a device that has few of them.
//!
//! Both packs are one gzip file of JSON lines ([`crate::store::packs`]). They
//! are sent with `Content-Encoding: gzip`, so a client reads lines, and can check
//! and keep each one as it arrives. A pack is a shortcut and never a promise:
//! whoever misses a line afterwards asks for that resource itself.

use super::*;
use crate::store::packs;

/// `kind` is the media type of the lines, once they are unpacked.
pub(crate) fn gzip_response(
    bytes: axum::body::Bytes,
    kind: &str,
    cache_control: &str,
    etag: Option<&str>,
) -> Response {
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, kind)
        .header(header::CONTENT_ENCODING, "gzip")
        .header(header::CACHE_CONTROL, cache_control)
        .header(header::CONTENT_LENGTH, bytes.len());
    if let Some(etag) = etag {
        response = response.header(header::ETAG, manifest_etag(etag));
    }
    response
        .body(Body::from(bytes))
        .expect("valid gzip response")
}

pub(crate) const LINES: &str = "application/x-ndjson";
/// The address stays while the content changes.
const PACK_CACHE: &str = "private, no-cache";

fn unchanged(etag: &str) -> Response {
    (
        StatusCode::NOT_MODIFIED,
        [
            (header::CACHE_CONTROL, PACK_CACHE.to_owned()),
            (header::ETAG, manifest_etag(etag)),
        ],
    )
        .into_response()
}

/// `GET /api/pack/<slug>`: every text of a book with its transcripts, units and
/// marks, as the last publish that changed a text of it found them.
pub(crate) async fn api_book_pack(
    State(state): State<SharedState>,
    axum::extract::Path(slug): axum::extract::Path<String>,
    headers: HeaderMap,
) -> Response {
    let hash = match state.store.book_pack(&slug).await {
        Ok(Some(hash)) => hash,
        Ok(None) => return (StatusCode::NOT_FOUND, "no pack").into_response(),
        Err(error) => return store_unavailable("book pack", error),
    };
    if manifest_not_modified(&headers, &hash) {
        return unchanged(&hash);
    }
    match state.obj.get(&hash).await {
        Ok(bytes) => gzip_response(bytes.into(), LINES, PACK_CACHE, Some(&hash)),
        Err(error) => store_unavailable("book pack", error),
    }
}

/// `GET /api/pack`: every list of the manifest. It is built once for each root.
pub(crate) async fn api_list_pack(
    State(state): State<SharedState>,
    headers: HeaderMap,
) -> Response {
    // A chapter that gets its audio meanwhile moves the root.
    for _ in 0..3 {
        let root = match state.store.manifest_root().await {
            Ok(Some(root)) => root,
            Ok(None) => return (StatusCode::NOT_FOUND, "no pack").into_response(),
            Err(error) => return store_unavailable("manifest_root", error),
        };
        if manifest_not_modified(&headers, &root) {
            return unchanged(&root);
        }
        let mut cache = state.list_pack_cache.lock().await;
        if let Some(cached) = cache.as_ref().filter(|cached| cached.root == root) {
            return gzip_response(cached.body.clone(), LINES, PACK_CACHE, Some(&root));
        }
        let body = match list_pack(&state, &root).await {
            Ok(body) => body,
            Err(error) => return store_unavailable("list pack", error),
        };
        match state.store.manifest_root().await {
            Ok(Some(now)) if now == root => {}
            Ok(_) => continue,
            Err(error) => return store_unavailable("manifest_root", error),
        }
        *cache = Some(CachedJson {
            root: root.clone(),
            body: body.clone(),
        });
        return gzip_response(body, LINES, PACK_CACHE, Some(&root));
    }
    store_unavailable("list pack", "the library keeps changing".into())
}

async fn list_pack(state: &AppState, root: &str) -> Result<axum::body::Bytes, String> {
    let chapters = state.store.dag_chapters().await?;
    let slugs = chapters.iter().map(|c| c.book_slug.as_str()).collect();
    let mut lines = Vec::new();
    for list in list_resources(state, root, slugs).await? {
        let body = list.body(state).await?;
        packs::line(&mut lines, &list.hash, "list", &body);
    }
    let packed = tokio::task::spawn_blocking(move || packs::pack_lines(&lines));
    let packed = packed.await.map_err(|error| error.to_string())??;
    Ok(packed.bytes.into())
}
