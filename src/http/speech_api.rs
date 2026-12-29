//! Book-scoped speech choices. URLs and hashes always refer to one recipe;
//! choosing a voice never mutates the shared book default or another device.
use super::*;

async fn legacy_voice(state: &AppState, book: &str, rendition: &str) -> Option<String> {
    let cat = state.catalog.read().await;
    cat.book(book)
        .and_then(|b| {
            RenditionKind::parse(rendition)
                .and_then(|kind| b.rendition(kind))
                .and_then(|r| r.voice.clone())
                .or_else(|| {
                    b.rendition(RenditionKind::Audio)
                        .and_then(|r| r.voice.clone())
                })
        })
        .or_else(|| state.tts_voice.clone())
}

pub(crate) async fn default_voice(state: &AppState, row: &ChapterRecord) -> Result<String, String> {
    let config = state
        .store
        .speech_policy(&row.book_slug, &row.rendition)
        .await?;
    Ok(config.resolve(
        &row.lang,
        &row.rel_path,
        legacy_voice(state, &row.book_slug, &row.rendition)
            .await
            .as_deref(),
    ))
}

pub(crate) async fn api_speech_book(
    State(state): State<SharedState>,
    axum::extract::Path(slug): axum::extract::Path<String>,
) -> Response {
    match speech_book(&state, &slug).await {
        Ok(value) => Json(value).into_response(),
        Err(error) => store_unavailable("speech choices", error),
    }
}

pub(crate) async fn speech_book(state: &AppState, slug: &str) -> Result<serde_json::Value, String> {
    let mut sources = state.store.speech_sources(slug).await?;
    // The store names no order, and the manifest addresses this list by content.
    sources.sort_by(|a, b| {
        (&a.rendition, &a.lang, &a.rel_path).cmp(&(&b.rendition, &b.lang, &b.rel_path))
    });
    let assets = state.store.speech_assets(Some(slug)).await?;
    let assets: HashMap<_, _> = assets
        .iter()
        .map(|asset| {
            (
                (
                    asset.rendition.as_str(),
                    asset.lang.as_str(),
                    asset.rel_path.as_str(),
                    asset.profile.as_str(),
                ),
                asset,
            )
        })
        .collect();
    let mut chapters = Vec::new();
    let mut policies = serde_json::Map::new();
    let audio_on = state.store.audio_on(slug).await?;
    for rendition in ["text", "audio"] {
        let config = state.store.speech_policy(slug, rendition).await?;
        let mut layers = serde_json::to_value(&config).map_err(|e| e.to_string())?;
        // Installed readers know the switch as this setting of the book.
        layers["book"]["generation"] = if audio_on { "all" } else { "on_demand" }.into();
        policies.insert(rendition.into(), layers);
        let legacy = legacy_voice(state, slug, rendition).await;
        for source in sources.iter().filter(|s| s.rendition == rendition) {
            let effective = config.effective(&source.lang, &source.rel_path);
            let options = &effective.options;
            let default = options.default_for(&source.lang, legacy.as_deref());
            let available = if !options.has_audio_options() {
                Vec::new()
            } else {
                options.available_voices(&source.lang, legacy.as_deref())
            };
            let recipes: Vec<_> = available
                .into_iter()
                .map(|voice| {
                    let recipe = options.recipe(&voice);
                    let label = speech::label(&voice);
                    (voice, recipe.encode(), recipe.id(), label)
                })
                .collect();
            let choices: Vec<_> = recipes.iter().map(|(voice, recipe, profile, label)| {
                let asset = assets.get(&(rendition,source.lang.as_str(),source.rel_path.as_str(),profile.as_str()));
                let is_baked_default = (source.audio_voice.as_deref()==Some(recipe) || (!options.has_audio_options() && source.audio_voice.as_deref().is_none_or(|v|v==voice))) && source.audio_hash.is_some() && source.marks_hash.is_some();
                let (status,audio,marks,bytes) = if is_baked_default {
                    ("ready",source.audio_hash.as_ref(),source.marks_hash.as_ref(),source.audio_size)
                } else if let Some(asset) = asset {
                    (asset.status.as_str(),asset.audio_hash.as_ref(),asset.marks_hash.as_ref(),asset.audio_size)
                } else if voice == &default && let Some(status) = &source.job_status {
                    (status.as_str(),None,None,None)
                } else { ("available",None,None,None) };
                serde_json::json!({"id":voice,"label":label,"status":status,"audio_hash":audio,"marks_hash":marks,"bytes":bytes})
            }).collect();
            let bitrate = if !options.has_audio_options() {
                24
            } else {
                options.bitrate_kbps.unwrap_or(96)
            };
            let mut chapter = serde_json::json!({"id":format!("{rendition}/{}/{}",source.lang,source.rel_path),"default_voice":default,"voices":choices,"effective":{"default_voice":default,"bitrate_kbps":bitrate,"speed_percent":options.speed_percent.unwrap_or(100),"sources":effective.sources},"encoding":{"container":"caf","codec":"mp3","sample_rate_hz":24000,"channels":1,"bitrate_kbps":bitrate,"speed_percent":options.speed_percent.unwrap_or(100)}});
            // An imported timeline is independent of the synthesizer's
            // available voices. Older readers retain the ordinary default.
            if source.marks_mime.as_deref() == Some(crate::store::bodies::BUNDLE_MIME) {
                chapter["recording"] = serde_json::json!({
                    "id": default, "label": speech::label(&default), "status": "ready",
                    "audio_hash": source.audio_hash, "marks_hash":source.marks_hash,
                    "bytes":source.audio_size
                });
                chapter["encoding"]["container"] = "mp3".into();
            }
            if source.silent {
                chapter["silent"] = true.into();
            } else if recipes.is_empty() {
                // Without settings no voice is named, so the chapter says itself how
                // far its audio is.
                chapter["status"] = match (&source.audio_hash, &source.job_status) {
                    (Some(_), _) => "ready",
                    (None, Some(status)) => status.as_str(),
                    (None, None) => "available",
                }
                .into();
            }
            chapters.push(chapter);
        }
    }
    let mut installed = Vec::new();
    if std::env::var_os("LIVEVIEW_KOKORO_TTS_CMD").is_some() {
        installed.extend(["kokoro:af_heart", "kokoro:af_bella"]);
    }
    let mut book = serde_json::json!({"audio_on":audio_on,"chapters":chapters,"policies":policies,"installed_voices":installed,"bitrates_kbps":[32,48,64,96,128,160]});
    if state.tts_cmd.is_none() {
        // A reader then offers no audio that nobody would make.
        book["speech_engine"] = false.into();
    }
    Ok(book)
}

#[derive(serde::Deserialize)]
pub(crate) struct PolicyRequest {
    #[serde(default)]
    rendition: Option<String>,
    #[serde(default)]
    chapter: Option<String>,
    speech: speech::SpeechConfig,
}

pub(crate) async fn api_speech_defaults(State(state): State<SharedState>) -> Response {
    match state.store.speech_policy("", "").await {
        Ok(policy) => Json(policy.global).into_response(),
        Err(error) => store_unavailable("speech defaults", error),
    }
}

pub(crate) async fn api_preparation(State(state): State<SharedState>) -> Response {
    match state.store.preparation_status(None).await {
        Ok(value) => Json(value).into_response(),
        Err(error) => store_unavailable("audio preparation", error),
    }
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PreparationRequest {
    paused: bool,
}
pub(crate) async fn api_set_preparation(
    State(state): State<SharedState>,
    Json(request): Json<PreparationRequest>,
) -> Response {
    match state.store.preparation_status(Some(request.paused)).await {
        Ok(value) => Json(value).into_response(),
        Err(error) => store_unavailable("audio preparation", error),
    }
}
pub(crate) async fn api_set_speech_defaults(
    State(state): State<SharedState>,
    Json(config): Json<speech::SpeechConfig>,
) -> Response {
    if let Err(error) = config.validate() {
        return (StatusCode::BAD_REQUEST, error).into_response();
    }
    match state
        .store
        .set_speech_scope(None, None, None, &config)
        .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => store_unavailable("speech defaults", error),
    }
}

pub(crate) async fn api_set_speech(
    State(state): State<SharedState>,
    axum::extract::Path(slug): axum::extract::Path<String>,
    Json(request): Json<PolicyRequest>,
) -> Response {
    if let Err(error) = request.speech.validate() {
        return (StatusCode::BAD_REQUEST, error).into_response();
    }
    let cat = state.catalog.read().await;
    let exists = match &request.rendition {
        Some(rendition) => RenditionKind::parse(rendition)
            .and_then(|kind| cat.book(&slug).and_then(|b| b.rendition(kind)))
            .is_some(),
        None => cat.book(&slug).is_some() && request.chapter.is_none(),
    };
    drop(cat);
    if !exists {
        return StatusCode::NOT_FOUND.into_response();
    }
    // An installed reader switches the audio of a book with this setting.
    if request.rendition.is_none()
        && let Some(generation) = request.speech.options.generation
        && let Err(error) = state
            .store
            .set_audio(&slug, generation == speech::Generation::All, None, None)
            .await
    {
        return store_unavailable("audio switch", error);
    }
    match state
        .store
        .set_speech_scope(
            Some(&slug),
            request.rendition.as_deref(),
            request.chapter.as_deref(),
            &request.speech,
        )
        .await
    {
        Ok(()) => {
            let _ = state.tx.send(
                WsMessage::ChapterReady {
                    book: slug.clone(),
                    rendition: request.rendition.clone(),
                    lang: None,
                    path: None,
                }
                .to_frame(),
            );
            StatusCode::NO_CONTENT.into_response()
        }
        Err(error) => store_unavailable("speech policy", error),
    }
}

#[derive(serde::Deserialize)]
pub(crate) struct AudioSwitch {
    on: bool,
    /// The chapter to begin with, as `<rendition>/<language>/<path>`.
    #[serde(default)]
    first: Option<String>,
    /// When the reader chose, for a request that waited on the device.
    #[serde(default)]
    ts: Option<i64>,
}

/// `PUT /api/audio/<slug>`: whether the server makes audio for this book. On
/// queues what is missing and what failed; off ends the work and keeps every
/// recording. Like the other writes of a reader it answers 204 whether it was
/// stored or lost to a newer choice.
pub(crate) async fn api_set_audio(
    State(state): State<SharedState>,
    axum::extract::Path(slug): axum::extract::Path<String>,
    Json(request): Json<AudioSwitch>,
) -> Response {
    if state.catalog.read().await.book(&slug).is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut parts = request.first.as_deref().unwrap_or_default().splitn(3, '/');
    let first = match (parts.next(), parts.next(), parts.next()) {
        (Some(rendition), Some(lang), Some(path)) => Some((rendition, lang, path)),
        _ => None,
    };
    if let Err(error) = state
        .store
        .set_audio(&slug, request.on, first, request.ts)
        .await
    {
        return store_unavailable("audio switch", error);
    }
    let changed = WsMessage::ChapterReady {
        book: slug,
        rendition: None,
        lang: None,
        path: None,
    };
    let _ = state.tx.send(changed.to_frame());
    StatusCode::NO_CONTENT.into_response()
}

#[derive(serde::Deserialize)]
pub(crate) struct VoiceRequest {
    voice: String,
}

pub(crate) async fn api_request_speech(
    State(state): State<SharedState>,
    Query(query): Query<FileQuery>,
    Json(request): Json<VoiceRequest>,
) -> Response {
    let Some(ctx) = resolve_req(&state, &query).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let result = async {
        let (row, _) = ctx.chapter(&state).await?.ok_or("Chapter not found")?;
        let config = state
            .store
            .speech_policy(&row.book_slug, &row.rendition)
            .await?;
        let config = config.effective(&row.lang, &row.rel_path).options;
        if !config
            .available_voices(
                &row.lang,
                legacy_voice(&state, &row.book_slug, &row.rendition)
                    .await
                    .as_deref(),
            )
            .contains(&request.voice)
        {
            return Err("This voice is not allowed for this book".to_string());
        }
        if state.tts_cmd.is_none()
            || (request.voice.starts_with("kokoro:")
                && std::env::var_os("LIVEVIEW_KOKORO_TTS_CMD").is_none())
        {
            return Err("This speech engine is unavailable on the server".into());
        }
        state
            .store
            .queue_speech(&row, &config.recipe(&request.voice))
            .await
    }
    .await;
    match result {
        Ok(()) => (
            StatusCode::ACCEPTED,
            Json(serde_json::json!({"status":"queued"})),
        )
            .into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, error).into_response(),
    }
}
