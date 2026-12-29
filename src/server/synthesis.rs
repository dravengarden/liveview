//! Chapter narration synthesis shared by the speech worker and the on-demand
//! HTTP fallback: the synthesize → encode → store pipeline that turns the texts of
//! a script into an audio + marks pair of content-addressed blobs.

use crate::server::encoding::{AUDIO_VARIANT, encode_speech_audio};
use crate::store::blobs::put_blob;
use crate::store::content::{BlobStore, ContentStore};

/// Synthesize `texts` with `voice`, encode the canonical CAF, and store audio
/// and marks as content-addressed blobs. Returns `(audio_hash, marks_hash)`.
/// The synthesized MP3 is only an encoder input and is never persisted.
pub async fn synthesize_chapter(
    store: &(impl ContentStore + ?Sized),
    obj: &(impl BlobStore + ?Sized),
    command: &str,
    voice: &str,
    texts: &[String],
) -> Result<(String, String), String> {
    let (mp3, marks) = crate::server::audio::synthesize(command, voice, texts).await?;
    let marks_json = serde_json::to_vec(&marks).map_err(|e| format!("encode marks: {e}"))?;
    let caf = encode_speech_audio(mp3, voice).await?;
    let audio_hash = put_blob(store, obj, caf, AUDIO_VARIANT.mime).await?;
    let marks_hash = put_blob(store, obj, marks_json, "application/json").await?;
    Ok((audio_hash, marks_hash))
}
