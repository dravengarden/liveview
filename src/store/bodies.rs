//! Objects that hold text: a chapter's body, a sidebar tree, and the pack of a
//! book ([`super::packs`]). All are gzip JSON.
//!
//! A body is named by its **uncompressed** bytes, so another version of the
//! compressor does not rename it; the others are named by their stored bytes.

use std::io::{Read, Write};

use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use serde::{Deserialize, Serialize};

pub const BUNDLE_MIME: &str = "application/vnd.narrakit.bundle+json";
pub const BODY_MIME: &str = "application/vnd.liveview.body+gzip";
pub const DOCUMENT_MIME: &str = "application/vnd.liveview.body+gzip; version=2";
pub const PACK_MIME: &str = "application/vnd.liveview.pack+gzip";
pub const TREE_MIME: &str = "application/vnd.liveview.tree+gzip";

/// What a chapter says: the rendered HTML that readers show and the source that
/// publishing and narration read.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Body {
    v: u32,
    pub html: Option<String>,
    pub source: Option<String>,
}

/// An object ready to be stored.
pub struct Packed {
    pub hash: String,
    pub bytes: Vec<u8>,
}

impl Body {
    pub fn new(html: Option<String>, source: Option<String>) -> Self {
        Self { v: 1, html, source }
    }

    pub fn pack(&self) -> Result<Packed, String> {
        let json = serde_json::to_vec(self).map_err(|error| format!("encode body: {error}"))?;
        pack_document(&json)
    }

    pub fn unpack(bytes: &[u8]) -> Result<Self, String> {
        let body: Self = serde_json::from_slice(&gunzip(bytes)?)
            .map_err(|error| format!("decode body: {error}"))?;
        match body.v {
            1 => Ok(body),
            other => Err(format!("body version {other} is not known")),
        }
    }
}

pub fn pack_document(json: &[u8]) -> Result<Packed, String> {
    Ok(Packed {
        hash: blake3::hash(json).to_hex().to_string(),
        bytes: gzip(json)?,
    })
}

pub fn pack_tree(json: &str) -> Result<Packed, String> {
    let bytes = gzip(json.as_bytes())?;
    Ok(Packed {
        hash: blake3::hash(&bytes).to_hex().to_string(),
        bytes,
    })
}

pub fn unpack_tree(bytes: &[u8]) -> Result<String, String> {
    String::from_utf8(gunzip(bytes)?).map_err(|error| format!("decode tree: {error}"))
}

/// The name that stored bytes of this type must have.
pub fn hash_of(mime: &str, bytes: &[u8]) -> Result<String, String> {
    let hash = if matches!(mime, BODY_MIME | DOCUMENT_MIME) {
        blake3::hash(&gunzip(bytes)?)
    } else {
        blake3::hash(bytes)
    };
    Ok(hash.to_hex().to_string())
}

/// The header carries no time or name, so equal text gives equal bytes.
pub(super) fn gzip(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(bytes)
        .and_then(|()| encoder.finish())
        .map_err(|error| format!("compress: {error}"))
}

pub fn gunzip(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut plain = Vec::new();
    GzDecoder::new(bytes)
        .read_to_end(&mut plain)
        .map_err(|error| format!("decompress: {error}"))?;
    Ok(plain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_body_is_named_by_its_uncompressed_bytes() {
        let body = Body::new(Some("<p>潮</p>".into()), Some("潮".into()));
        let packed = body.pack().unwrap();
        assert_eq!(Body::unpack(&packed.bytes).unwrap(), body);
        assert_eq!(hash_of(BODY_MIME, &packed.bytes).unwrap(), packed.hash);
        let json = r#"{"v":1,"html":"<p>潮</p>","source":"潮"}"#;
        assert_eq!(packed.hash, blake3::hash(json.as_bytes()).to_string());
        assert_eq!(body.pack().unwrap().bytes, packed.bytes);
    }

    #[test]
    fn a_tree_is_named_by_its_stored_bytes() {
        let packed = pack_tree("[]").unwrap();
        assert_eq!(unpack_tree(&packed.bytes).unwrap(), "[]");
        assert_eq!(hash_of(TREE_MIME, &packed.bytes).unwrap(), packed.hash);
    }

    #[test]
    fn a_body_of_a_later_version_is_refused() {
        let later = gzip(br#"{"v":2,"html":"","source":""}"#).unwrap();
        assert!(Body::unpack(&later).unwrap_err().contains("version 2"));
    }
}
