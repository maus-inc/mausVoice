use std::io::ErrorKind;
use std::path::Path as FsPath;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::streaming_sessions::{FinalizeClaim, FinalizeResult, TranscriptionSessionRegistry};

use crate::compute::ComputeMode;
use crate::downloads::DownloadArtifact;
use crate::errors::ApiError;
use crate::models::WhisperModel;
use crate::state::AppState;
use crate::transcription::{
    ComputeDevice, InferenceCancel, ModelValidationError, TranscriptionInput, TranscriptionSegment,
};
use crate::voice_activation::{
    ensure_vad_model, local_vad_model, Sensitivity, VoiceActivationSegment, VoiceActivationSession,
};

/// Two seconds of 16 kHz mono audio as `f32` little-endian bytes.
///
/// The activation worker sends 100 ms batches, so anything larger is a bug or an
/// abuse. The bound is applied to the route's body extractor so an oversized
/// body is refused before Axum buffers it, and again in the handler so a direct
/// call cannot decode past it.
const MAX_VOICE_ACTIVATION_CHUNK_BYTES: usize = 32_000 * std::mem::size_of::<f32>();

pub fn create_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(get_health))
        .route("/v1/models/:model/download", post(download_model))
        .route(
            "/v1/models/:model/download/:target",
            get(get_download_progress).post(handle_download_action),
        )
        .route(
            "/v1/models/:model/download/:job_id/:action",
            post(handle_job_action),
        )
        .route("/v1/models/:model", delete(delete_model))
        .route("/v1/models/:model/status", get(get_model_status))
        .route("/v1/devices", get(list_devices))
        .route("/v1/transcriptions", post(transcribe))
        .route(
            "/v1/transcriptions/sessions",
            post(create_transcription_session),
        )
        .route(
            "/v1/transcriptions/sessions/:session_id/chunks",
            post(append_transcription_session_chunk),
        )
        .route(
            "/v1/transcriptions/sessions/:session_id/finalize",
            post(finalize_transcription_session),
        )
        .route(
            "/v1/transcriptions/sessions/:session_id",
            delete(delete_transcription_session),
        )
        .route(
            "/v1/voice-activation/prepare",
            post(prepare_voice_activation),
        )
        .route(
            "/v1/voice-activation/streams",
            post(create_voice_activation_stream),
        )
        .route(
            "/v1/voice-activation/streams/:session_id/chunks",
            post(append_voice_activation_chunk)
                .layer(DefaultBodyLimit::max(MAX_VOICE_ACTIVATION_CHUNK_BYTES)),
        )
        .route(
            "/v1/voice-activation/streams/:session_id/finalize",
            post(finalize_voice_activation_stream),
        )
        .route(
            "/v1/voice-activation/streams/:session_id",
            delete(delete_voice_activation_stream),
        )
        .layer(DefaultBodyLimit::max(250 * 1024 * 1024))
        .with_state(state)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    status: &'static str,
    mode: &'static str,
}

async fn get_health(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        mode: state.config.mode.as_str(),
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DevicesResponse {
    devices: Vec<ComputeDevice>,
}

async fn list_devices(State(state): State<AppState>) -> Result<Json<DevicesResponse>, ApiError> {
    let devices = state
        .transcriber
        .list_devices()
        .await
        .map_err(|err| ApiError::internal("device_list_failed", err))?;

    Ok(Json(DevicesResponse { devices }))
}

#[derive(Debug, Deserialize)]
struct ModelPath {
    model: String,
}

#[derive(Debug, Deserialize)]
struct DownloadTargetPath {
    model: String,
    target: String,
}

#[derive(Debug, Deserialize)]
struct DownloadJobActionPath {
    model: String,
    job_id: String,
    action: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelStatusQuery {
    validate: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelStatusResponse {
    model: WhisperModel,
    downloaded: bool,
    valid: bool,
    /// Whether `valid` came from an actual validation pass. A list request that
    /// skips validation reports `checked: false` and leaves `valid` false so a
    /// presence check cannot be mistaken for a passing validation.
    checked: bool,
    file_bytes: Option<u64>,
    validation_error: Option<String>,
}

async fn download_model(
    State(state): State<AppState>,
    Path(path): Path<ModelPath>,
) -> Result<Json<crate::downloads::DownloadJobSnapshot>, ApiError> {
    let model = parse_model(&path.model)?;
    let model_download_lock = state.model_download_lock(model).await;
    // Validation/cleanup and registry job creation must be one per-model
    // critical section. Otherwise a concurrent request can start a worker
    // after the active-job check but before invalid artifacts are removed.
    let _model_download_guard = model_download_lock.lock().await;
    if model.is_onnx() {
        remove_invalid_onnx_bundle_before_download(&state, model).await?;
    }

    let client = state.http_client.clone();
    let artifacts = if model.is_onnx() {
        // One registry job owns the complete model bundle. Completion is not
        // published until every graph, weights file, and tokenizer/vocabulary
        // artifact is durable; any artifact failure is returned by this job.
        model
            .artifact_set()
            .into_iter()
            .map(|(name, url, sha256)| {
                DownloadArtifact::new_verified(
                    url,
                    model.artifact_path(&state.config.models_dir, name),
                    crate::downloads::MAX_MODEL_ARTIFACT_BYTES,
                    sha256,
                )
            })
            .collect()
    } else {
        // whisper.cpp ggml blobs travel the same verified pipeline: pinned
        // immutable revision + LFS SHA-256 (absent only when a developer
        // overrides the URL via the environment).
        vec![DownloadArtifact::new_verified(
            model.download_url(),
            state.model_path(model),
            crate::downloads::MAX_MODEL_ARTIFACT_BYTES,
            model.download_sha256(),
        )]
    };

    let snapshot = state
        .downloads
        .start_or_get_active(model, artifacts, client)
        .await
        .map_err(|err| ApiError::internal("download_start_failed", err))?;

    Ok(Json(snapshot))
}

/// A complete bundle may still be malformed or incompatible. The download
/// registry intentionally treats existing files as resumable artifacts, so an
/// invalid complete bundle must be evicted before retrying; otherwise every
/// non-empty file would be skipped and the retry would falsely complete.
async fn remove_invalid_onnx_bundle_before_download(
    state: &AppState,
    model: WhisperModel,
) -> Result<(), ApiError> {
    // Never remove files owned by a running or paused bundle worker. A repeated
    // download request should simply return that existing job.
    if state.downloads.get_active_job(model).await.is_some() {
        return Ok(());
    }

    let status = read_model_status(state, model, false).await?;
    if !status.downloaded {
        return Ok(());
    }

    let model_path = state.model_path(model);
    let model_path_for_task = model_path.clone();
    let validation_result = tokio::task::spawn_blocking(move || {
        crate::onnx_inference::validate_model_classified(model, &model_path_for_task)
    })
    .await
    .map_err(|err| {
        ApiError::internal(
            "model_validation_failed",
            format!("validation task join failed: {err}"),
        )
    })?;

    match validation_result {
        Ok(_) => return Ok(()),
        Err(crate::onnx_inference::OnnxModelValidationError::Runtime(error)) => {
            return Err(ApiError::internal(
                "model_validation_unavailable",
                format!(
                    "cannot validate '{}' without a working ONNX Runtime: {error}",
                    model.as_slug()
                ),
            ));
        }
        Err(crate::onnx_inference::OnnxModelValidationError::Artifact(_)) => {}
    }

    crate::onnx_inference::evict_model(&model_path);
    for (name, _, _) in model.artifact_set() {
        let artifact_path = model.artifact_path(&state.config.models_dir, name);
        match tokio::fs::remove_file(&artifact_path).await {
            Ok(()) => {}
            Err(err) if err.kind() == ErrorKind::NotFound => {}
            Err(err) => {
                return Err(ApiError::internal(
                    "invalid_model_cleanup_failed",
                    format!(
                        "failed to remove invalid artifact '{}' for '{}': {err}",
                        artifact_path.display(),
                        model.as_slug()
                    ),
                ));
            }
        }
        remove_partial_model_downloads(&artifact_path, model).await?;
    }
    state.downloads.clear_model_history(model).await;
    Ok(())
}

async fn get_download_progress(
    State(state): State<AppState>,
    Path(path): Path<DownloadTargetPath>,
) -> Result<Json<crate::downloads::DownloadJobSnapshot>, ApiError> {
    let model = parse_model(&path.model)?;
    let job_id = Uuid::parse_str(path.target.trim())
        .map_err(|_| ApiError::bad_request("invalid_job_id", "jobId must be a valid UUID"))?;

    let snapshot = state
        .downloads
        .get_job(model, job_id)
        .await
        .ok_or_else(|| ApiError::not_found("download_not_found", "download job was not found"))?;

    Ok(Json(snapshot))
}

#[derive(Clone, Copy)]
enum ResolvedDownloadTarget {
    Active,
    Job(Uuid),
}

async fn dispatch_download_action(
    state: &AppState,
    model: WhisperModel,
    target: ResolvedDownloadTarget,
    action: &str,
) -> Result<Json<crate::downloads::DownloadJobSnapshot>, ApiError> {
    let snapshot = match (action.trim(), target) {
        ("pause", ResolvedDownloadTarget::Active) => state.downloads.pause_active(model).await,
        ("pause", ResolvedDownloadTarget::Job(job_id)) => {
            state.downloads.pause_job(model, job_id).await
        }
        ("cancel", ResolvedDownloadTarget::Active) => state.downloads.cancel_active(model).await,
        ("cancel", ResolvedDownloadTarget::Job(job_id)) => {
            state.downloads.cancel_job(model, job_id).await
        }
        _ => {
            return Err(ApiError::bad_request(
                "invalid_action",
                format!("unsupported download action '{action}'"),
            ));
        }
    };

    let not_found = match target {
        ResolvedDownloadTarget::Active => {
            format!("no active download found to {}", action.trim())
        }
        ResolvedDownloadTarget::Job(_) => "download job was not found".to_string(),
    };
    snapshot
        .map(Json)
        .ok_or_else(|| ApiError::not_found("download_not_found", not_found))
}

async fn handle_download_action(
    State(state): State<AppState>,
    Path(path): Path<DownloadTargetPath>,
) -> Result<Json<crate::downloads::DownloadJobSnapshot>, ApiError> {
    let model = parse_model(&path.model)?;
    dispatch_download_action(&state, model, ResolvedDownloadTarget::Active, &path.target).await
}

async fn handle_job_action(
    State(state): State<AppState>,
    Path(path): Path<DownloadJobActionPath>,
) -> Result<Json<crate::downloads::DownloadJobSnapshot>, ApiError> {
    let model = parse_model(&path.model)?;
    let job_id = Uuid::parse_str(path.job_id.trim())
        .map_err(|_| ApiError::bad_request("invalid_job_id", "jobId must be a valid UUID"))?;
    dispatch_download_action(
        &state,
        model,
        ResolvedDownloadTarget::Job(job_id),
        &path.action,
    )
    .await
}

async fn get_model_status(
    State(state): State<AppState>,
    Path(path): Path<ModelPath>,
    Query(query): Query<ModelStatusQuery>,
) -> Result<Json<ModelStatusResponse>, ApiError> {
    let model = parse_model(&path.model)?;
    let status = read_model_status(&state, model, query.validate.unwrap_or(true)).await?;
    Ok(Json(status))
}

async fn delete_model(
    State(state): State<AppState>,
    Path(path): Path<ModelPath>,
) -> Result<Json<ModelStatusResponse>, ApiError> {
    let model = parse_model(&path.model)?;
    let model_download_lock = state.model_download_lock(model).await;
    let _model_download_guard = model_download_lock.lock().await;

    if let Some(active_job) = state.downloads.get_active_job(model).await {
        if matches!(
            active_job.status,
            crate::downloads::DownloadJobStatus::Pending
                | crate::downloads::DownloadJobStatus::Running
        ) {
            return Err(ApiError::bad_request(
                "download_in_progress",
                format!(
                    "model '{}' is currently downloading; wait for it to finish before deleting",
                    model.as_slug()
                ),
            ));
        }
    }

    let model_path = state.model_path(model);
    match tokio::fs::remove_file(&model_path).await {
        Ok(_) => {}
        Err(err) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => {
            return Err(ApiError::internal(
                "model_delete_failed",
                format!("failed to delete model '{}': {err}", model.as_slug()),
            ));
        }
    }

    // Drop the cached native context with the file, or a deleted model keeps
    // its weights resident until eviction or sidecar exit.
    state.transcriber.evict_context(&model_path);

    // For ONNX models, also remove the rest of the artifact set and any
    // in-progress auxiliary fragments in the model-specific directory.
    if model.is_onnx() {
        crate::onnx_inference::evict_model(&model_path);
        for (name, _, _) in model.artifact_set() {
            let artifact_path = model.artifact_path(&state.config.models_dir, name);
            match tokio::fs::remove_file(&artifact_path).await {
                Ok(()) => {}
                Err(err) if err.kind() == ErrorKind::NotFound => {}
                Err(err) => {
                    return Err(ApiError::internal(
                        "model_delete_failed",
                        format!(
                            "failed to delete companion artifact '{}': {err}",
                            artifact_path.display()
                        ),
                    ));
                }
            }
            remove_partial_model_downloads(&artifact_path, model).await?;
        }
        if let Some(model_dir) = model_path.parent() {
            let _ = tokio::fs::remove_dir(model_dir).await;
        }
    } else {
        remove_partial_model_downloads(&model_path, model).await?;
    }
    state.downloads.clear_model_history(model).await;
    let status = read_model_status(&state, model, false).await?;
    Ok(Json(status))
}

fn default_hallucination_filter_enabled() -> bool {
    true
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranscribeRequest {
    model: WhisperModel,
    samples: Vec<f32>,
    sample_rate: u32,
    language: Option<String>,
    initial_prompt: Option<String>,
    device_id: Option<String>,
    #[serde(default = "default_hallucination_filter_enabled")]
    hallucination_filter_enabled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTranscriptionSessionRequest {
    model: WhisperModel,
    sample_rate: u32,
    language: Option<String>,
    initial_prompt: Option<String>,
    device_id: Option<String>,
    #[serde(default = "default_hallucination_filter_enabled")]
    hallucination_filter_enabled: bool,
}

#[derive(Debug, Deserialize)]
struct TranscriptionSessionPath {
    session_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateTranscriptionSessionResponse {
    session_id: Uuid,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppendTranscriptionChunkResponse {
    received_samples: usize,
    buffered_samples: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeleteTranscriptionSessionResponse {
    deleted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SegmentResponse {
    text: String,
    no_speech_prob: f32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TranscribeResponse {
    text: String,
    model: WhisperModel,
    inference_device: String,
    duration_ms: u128,
    segments: Vec<SegmentResponse>,
}

fn segments_to_response(segments: &[TranscriptionSegment]) -> Vec<SegmentResponse> {
    segments
        .iter()
        .map(|segment| SegmentResponse {
            text: segment.text.clone(),
            no_speech_prob: segment.no_speech_prob,
        })
        .collect()
}

/// Cancels native inference when the handler future is dropped.
///
/// Axum drops the handler future when the client disconnects. A `DELETE` is
/// still the explicit path, but a crashed or non-desktop client never sends
/// one, and a `spawn_blocking` task keeps running after its future is gone.
/// The guard sets the same abort flag the deadline callback samples.
struct CancelOnDrop {
    cancel: InferenceCancel,
    /// Set for a finalize that owns an in-flight session. A dropped handler
    /// must also release that entry and wake any request that joined it,
    /// otherwise a retry would wait for a result nobody will produce.
    session: Option<(TranscriptionSessionRegistry, Uuid)>,
}

impl CancelOnDrop {
    fn new(cancel: InferenceCancel) -> Self {
        Self {
            cancel,
            session: None,
        }
    }

    fn for_session(
        cancel: InferenceCancel,
        registry: TranscriptionSessionRegistry,
        session_id: Uuid,
    ) -> Self {
        Self {
            cancel,
            session: Some((registry, session_id)),
        }
    }
}

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.cancel.cancel();
        if let Some((registry, session_id)) = self.session.take() {
            match tokio::runtime::Handle::try_current() {
                Ok(handle) => {
                    handle.spawn(async move {
                        registry
                            .fail(
                                session_id,
                                ApiError::client_closed(
                                    "inference_cancelled",
                                    "request was cancelled before inference finished",
                                ),
                            )
                            .await;
                    });
                }
                Err(error) => {
                    // An axum handler always drops inside its runtime. This
                    // branch is defensive for a future caller; the waiter has
                    // its own timeout and the in-flight entry expires.
                    tracing::warn!(
                        %error,
                        %session_id,
                        "a cancelled finalize could not be released because no Tokio runtime is current"
                    );
                }
            }
        }
    }
}

fn finalize_result_response(result: FinalizeResult) -> TranscribeResponse {
    TranscribeResponse {
        text: result.text,
        model: result.model,
        inference_device: result.inference_device,
        duration_ms: result.duration_ms,
        segments: segments_to_response(&result.segments),
    }
}

async fn transcribe(
    State(state): State<AppState>,
    Json(request): Json<TranscribeRequest>,
) -> Result<Json<TranscribeResponse>, ApiError> {
    let model_path = ensure_model_downloaded(&state, request.model).await?;

    let cancel = InferenceCancel::default();
    let _cancel_guard = CancelOnDrop::new(cancel.clone());
    let started = Instant::now();
    let output = run_transcription_request(
        TranscriptionRequestParams {
            state: &state,
            model: request.model,
            model_path,
            samples: request.samples,
            sample_rate: request.sample_rate,
            language: request.language,
            initial_prompt: request.initial_prompt,
            device_id: request.device_id,
            hallucination_filter_enabled: request.hallucination_filter_enabled,
        },
        cancel,
    )
    .await?;

    Ok(Json(TranscribeResponse {
        text: output.text,
        model: request.model,
        inference_device: output.inference_device,
        duration_ms: started.elapsed().as_millis(),
        segments: segments_to_response(&output.segments),
    }))
}

async fn create_transcription_session(
    State(state): State<AppState>,
    Json(request): Json<CreateTranscriptionSessionRequest>,
) -> Result<Json<CreateTranscriptionSessionResponse>, ApiError> {
    let _ = ensure_model_downloaded(&state, request.model).await?;

    let session_id = state
        .transcription_sessions
        .create(
            crate::streaming_sessions::BufferedTranscriptionSessionInput {
                model: request.model,
                sample_rate: request.sample_rate,
                language: request.language,
                initial_prompt: request.initial_prompt,
                device_id: request.device_id,
                hallucination_filter_enabled: request.hallucination_filter_enabled,
            },
        )
        .await;

    Ok(Json(CreateTranscriptionSessionResponse { session_id }))
}

async fn append_transcription_session_chunk(
    State(state): State<AppState>,
    Path(path): Path<TranscriptionSessionPath>,
    bytes: Bytes,
) -> Result<Json<AppendTranscriptionChunkResponse>, ApiError> {
    let session_id = parse_session_id(&path.session_id)?;
    let samples = decode_f32le_samples(bytes.as_ref())?;
    let received_samples = samples.len();

    let buffered_samples = state
        .transcription_sessions
        .append_samples(session_id, samples)
        .await
        .ok_or_else(|| {
            ApiError::not_found(
                "session_not_found",
                "transcription session does not exist or has already completed",
            )
        })?;

    Ok(Json(AppendTranscriptionChunkResponse {
        received_samples,
        buffered_samples,
    }))
}

async fn finalize_transcription_session(
    State(state): State<AppState>,
    Path(path): Path<TranscriptionSessionPath>,
) -> Result<Json<TranscribeResponse>, ApiError> {
    let session_id = parse_session_id(&path.session_id)?;
    let claim = state
        .transcription_sessions
        .take_for_finalize(session_id)
        .await
        .ok_or_else(|| {
            ApiError::not_found(
                "session_not_found",
                "transcription session does not exist or has already completed",
            )
        })?;

    match claim {
        // The first request finished, so a retry replays its outcome, failure
        // included, instead of starting a second inference.
        FinalizeClaim::Complete(Ok(result)) => Ok(Json(finalize_result_response(result))),
        FinalizeClaim::Complete(Err(error)) => Err(error),
        // The first request is still running. Join it rather than starting a
        // second native run, which is how retries used to double the work.
        FinalizeClaim::Wait(receiver) => {
            let wait = state.transcriber.inference_timeout() + Duration::from_secs(5);
            match tokio::time::timeout(wait, receiver).await {
                Ok(Ok(Ok(result))) => Ok(Json(finalize_result_response(result))),
                Ok(Ok(Err(error))) => Err(error),
                Ok(Err(_)) => Err(ApiError::internal(
                    "transcription_failed",
                    "finalize result channel closed",
                )),
                Err(_) => Err(ApiError::gateway_timeout(
                    "inference_timeout",
                    "inference timed out while waiting for the original request",
                )),
            }
        }
        FinalizeClaim::Run(session, cancel) => {
            let model = session.model;
            let _cancel_guard = CancelOnDrop::for_session(
                cancel.clone(),
                state.transcription_sessions.clone(),
                session_id,
            );
            let model_path = match ensure_model_downloaded(&state, model).await {
                Ok(path) => path,
                Err(error) => {
                    state
                        .transcription_sessions
                        .fail(session_id, error.clone())
                        .await;
                    return Err(error);
                }
            };
            let started = Instant::now();
            let output = run_transcription_request(
                TranscriptionRequestParams {
                    state: &state,
                    model,
                    model_path,
                    samples: session.samples,
                    sample_rate: session.sample_rate,
                    language: session.language,
                    initial_prompt: session.initial_prompt,
                    device_id: session.device_id,
                    hallucination_filter_enabled: session.hallucination_filter_enabled,
                },
                cancel,
            )
            .await;

            match output {
                Ok(output) => {
                    let result = FinalizeResult {
                        model,
                        text: output.text,
                        inference_device: output.inference_device,
                        segments: output.segments,
                        duration_ms: started.elapsed().as_millis(),
                    };
                    state
                        .transcription_sessions
                        .complete(session_id, result.clone())
                        .await;
                    Ok(Json(finalize_result_response(result)))
                }
                Err(error) => {
                    state
                        .transcription_sessions
                        .fail(session_id, error.clone())
                        .await;
                    Err(error)
                }
            }
        }
    }
}

async fn delete_transcription_session(
    State(state): State<AppState>,
    Path(path): Path<TranscriptionSessionPath>,
) -> Result<Json<DeleteTranscriptionSessionResponse>, ApiError> {
    let session_id = parse_session_id(&path.session_id)?;
    let deleted = state.transcription_sessions.remove(session_id).await;
    Ok(Json(DeleteTranscriptionSessionResponse { deleted }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateVoiceActivationStreamRequest {
    model: WhisperModel,
    sample_rate: u32,
    language: Option<String>,
    sensitivity: Sensitivity,
    #[serde(default = "default_hallucination_filter_enabled")]
    hallucination_filter_enabled: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateVoiceActivationStreamResponse {
    session_id: Uuid,
}

#[derive(Debug, Deserialize)]
struct VoiceActivationStreamPath {
    session_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppendVoiceActivationChunkResponse {
    received_samples: usize,
    segments: Vec<VoiceActivationSegment>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FinalizeVoiceActivationStreamResponse {
    segments: Vec<VoiceActivationSegment>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeleteVoiceActivationStreamResponse {
    deleted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PrepareVoiceActivationResponse {
    prepared: bool,
}

/// Install the voice activation detector explicitly. This is the only path that
/// downloads it, so opening a stream never reaches the network.
async fn prepare_voice_activation(
    State(state): State<AppState>,
) -> Result<Json<PrepareVoiceActivationResponse>, ApiError> {
    ensure_vad_model(&state)
        .await
        .map_err(|error| ApiError::internal("voice_activation_prepare_failed", error))?;
    Ok(Json(PrepareVoiceActivationResponse { prepared: true }))
}

async fn create_voice_activation_stream(
    State(state): State<AppState>,
    Json(request): Json<CreateVoiceActivationStreamRequest>,
) -> Result<Json<CreateVoiceActivationStreamResponse>, ApiError> {
    if request.sample_rate != 16_000 {
        return Err(ApiError::bad_request(
            "invalid_sample_rate",
            "voice activation audio must be 16 kHz",
        ));
    }
    let model_path = ensure_model_downloaded(&state, request.model).await?;
    // Validate only. Opening a stream must never trigger a download; the
    // explicit prepare endpoint installs the detector first.
    let vad_model = local_vad_model(&state)
        .await
        .map_err(|error| ApiError::internal("voice_activation_vad_missing", error))?;
    // Reserve before the detector is built: construction allocates the native
    // audio buffer, so a burst of creates must be refused here rather than after
    // the memory is already committed. A failed build drops the reservation.
    let reservation = state
        .voice_activation_sessions
        .reserve()
        .await
        .map_err(|error| ApiError::unavailable("voice_activation_capacity", error))?;
    let session = tokio::task::spawn_blocking(move || {
        VoiceActivationSession::new(
            request.model,
            model_path,
            request.language,
            request.sensitivity,
            request.hallucination_filter_enabled,
            &vad_model,
        )
    })
    .await
    .map_err(|error| ApiError::internal("voice_activation_start_failed", error.to_string()))?
    .map_err(|error| ApiError::internal("voice_activation_start_failed", error))?;

    let session_id = state
        .voice_activation_sessions
        .create(session, reservation)
        .await;
    Ok(Json(CreateVoiceActivationStreamResponse { session_id }))
}

async fn append_voice_activation_chunk(
    State(state): State<AppState>,
    Path(path): Path<VoiceActivationStreamPath>,
    bytes: Bytes,
) -> Result<Json<AppendVoiceActivationChunkResponse>, ApiError> {
    let session_id = parse_session_id(&path.session_id)?;
    let session = state
        .voice_activation_sessions
        .get(session_id)
        .await
        .ok_or_else(|| {
            ApiError::not_found(
                "voice_activation_session_not_found",
                "voice activation session does not exist",
            )
        })?;
    // Two seconds at 16 kHz. The worker sends 100 ms batches, so a much larger
    // chunk is a bug or an abuse and must not be decoded into memory. The route
    // applies the same bound to its body extractor, so an oversized body is
    // refused before Axum buffers it rather than after.
    if bytes.len() > MAX_VOICE_ACTIVATION_CHUNK_BYTES {
        return Err(ApiError::bad_request(
            "voice_activation_chunk_too_large",
            "voice activation chunk exceeds the two second limit",
        ));
    }
    let samples = decode_f32le_samples(bytes.as_ref())?;
    let received_samples = samples.len();
    let segments = tokio::task::spawn_blocking(move || {
        let mut guard = session
            .lock()
            .map_err(|_| "voice activation session lock poisoned".to_string())?;
        guard.append(&samples)
    })
    .await
    .map_err(|error| ApiError::internal("voice_activation_append_failed", error.to_string()))?
    .map_err(|error| ApiError::internal("voice_activation_append_failed", error))?;

    Ok(Json(AppendVoiceActivationChunkResponse {
        received_samples,
        segments,
    }))
}

async fn finalize_voice_activation_stream(
    State(state): State<AppState>,
    Path(path): Path<VoiceActivationStreamPath>,
) -> Result<Json<FinalizeVoiceActivationStreamResponse>, ApiError> {
    let session_id = parse_session_id(&path.session_id)?;
    let session = state
        .voice_activation_sessions
        .remove(session_id)
        .await
        .ok_or_else(|| {
            ApiError::not_found(
                "voice_activation_session_not_found",
                "voice activation session does not exist",
            )
        })?;
    let segments = tokio::task::spawn_blocking(move || {
        let mut guard = session
            .lock()
            .map_err(|_| "voice activation session lock poisoned".to_string())?;
        guard.finalize()
    })
    .await
    .map_err(|error| ApiError::internal("voice_activation_finalize_failed", error.to_string()))?
    .map_err(|error| ApiError::internal("voice_activation_finalize_failed", error))?;

    Ok(Json(FinalizeVoiceActivationStreamResponse { segments }))
}

async fn delete_voice_activation_stream(
    State(state): State<AppState>,
    Path(path): Path<VoiceActivationStreamPath>,
) -> Result<Json<DeleteVoiceActivationStreamResponse>, ApiError> {
    let session_id = parse_session_id(&path.session_id)?;
    let session = state.voice_activation_sessions.remove(session_id).await;
    let deleted = session.is_some();
    if let Some(session) = session {
        // Mark the session cancelled before releasing it. An append already
        // queued behind the session lock then returns without running the
        // recogniser, so a stream the desktop abandoned costs nothing further.
        let _ = tokio::task::spawn_blocking(move || {
            if let Ok(mut guard) = session.lock() {
                guard.cancel();
            }
        })
        .await;
    }
    Ok(Json(DeleteVoiceActivationStreamResponse { deleted }))
}

fn parse_model(value: &str) -> Result<WhisperModel, ApiError> {
    WhisperModel::from_slug(value).ok_or_else(|| {
        ApiError::bad_request(
            "invalid_model",
            format!(
                "unsupported model '{}'; supported values: {}",
                value,
                WhisperModel::supported().join(", ")
            ),
        )
    })
}

fn parse_session_id(value: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(value.trim())
        .map_err(|_| ApiError::bad_request("invalid_session_id", "sessionId must be a valid UUID"))
}

fn decode_f32le_samples(bytes: &[u8]) -> Result<Vec<f32>, ApiError> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }

    if !bytes.len().is_multiple_of(std::mem::size_of::<f32>()) {
        return Err(ApiError::bad_request(
            "invalid_audio_chunk",
            "audio chunk byte length must be a multiple of 4",
        ));
    }

    let mut samples = Vec::with_capacity(bytes.len() / std::mem::size_of::<f32>());
    for chunk in bytes.chunks_exact(std::mem::size_of::<f32>()) {
        let value = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        if value.is_finite() {
            samples.push(value);
        }
    }

    Ok(samples)
}

async fn ensure_model_downloaded(
    state: &AppState,
    model: WhisperModel,
) -> Result<PathBuf, ApiError> {
    let model_path = state.model_path(model);
    // Presence-only on the inference path. SHA-256 is verified at
    // download/admission (`DownloadArtifact::new_verified`) so each request
    // stays O(1) after the model is already on disk. Do not reintroduce
    // request-time digest scans here.
    let required_paths = if model.is_onnx() {
        model
            .artifact_set()
            .into_iter()
            .map(|(name, _, _digest)| model.artifact_path(&state.config.models_dir, name))
            .collect::<Vec<_>>()
    } else {
        vec![model_path.clone()]
    };

    for required_path in required_paths {
        let present = tokio::fs::metadata(&required_path)
            .await
            .map(|metadata| metadata.is_file() && metadata.len() > 0)
            .unwrap_or(false);
        if !present {
            return Err(ApiError::not_found(
                "model_not_downloaded",
                format!(
                    "model '{}' is not downloaded; call /v1/models/{}/download first",
                    model.as_slug(),
                    model.as_slug()
                ),
            ));
        }
    }

    Ok(model_path)
}

struct TranscriptionRequestParams<'a> {
    state: &'a AppState,
    model: WhisperModel,
    model_path: PathBuf,
    samples: Vec<f32>,
    sample_rate: u32,
    language: Option<String>,
    initial_prompt: Option<String>,
    device_id: Option<String>,
    hallucination_filter_enabled: bool,
}

async fn run_transcription_request(
    params: TranscriptionRequestParams<'_>,
    cancel: InferenceCancel,
) -> Result<crate::transcription::TranscriptionOutput, ApiError> {
    let TranscriptionRequestParams {
        state,
        model,
        model_path,
        samples,
        sample_rate,
        language,
        initial_prompt,
        device_id,
        hallucination_filter_enabled,
    } = params;
    state
        .transcriber
        .transcribe(
            TranscriptionInput {
                model,
                model_path,
                samples,
                sample_rate,
                language,
                initial_prompt,
                device_id,
                hallucination_filter_enabled,
            },
            cancel,
        )
        .await
        .map_err(|error| map_transcription_error(model, state.config.mode, error))
}

async fn read_model_status(
    state: &AppState,
    model: WhisperModel,
    validate: bool,
) -> Result<ModelStatusResponse, ApiError> {
    let model_path = state.model_path(model);
    let metadata = tokio::fs::metadata(&model_path).await.ok();

    let file_bytes = if model.is_onnx() {
        let mut total = 0_u64;
        let mut found = false;
        for (name, _, _) in model.artifact_set() {
            let artifact_path = model.artifact_path(&state.config.models_dir, name);
            if let Ok(meta) = tokio::fs::metadata(artifact_path).await {
                if meta.is_file() {
                    total = total.saturating_add(meta.len());
                    found = true;
                }
            }
        }
        found.then_some(total)
    } else {
        metadata.as_ref().map(|meta| meta.len())
    };

    let downloaded = if model.is_onnx() {
        // An ONNX model is only "downloaded" once the complete, model-specific
        // graph/weights/tokenizer artifact set is present on disk.
        let mut all_present = true;
        for (name, _, _) in model.artifact_set() {
            let artifact_path = model.artifact_path(&state.config.models_dir, name);
            match tokio::fs::metadata(&artifact_path).await {
                Ok(meta) if meta.is_file() && meta.len() > 0 => {}
                _ => {
                    all_present = false;
                    break;
                }
            }
        }
        all_present
    } else {
        metadata
            .as_ref()
            .map(|meta| meta.is_file() && meta.len() > 0)
            .unwrap_or(false)
    };

    if !downloaded {
        // Preserve the latest bundle failure on the model status endpoint as
        // well as on the job snapshot, so clients can diagnose a partial
        // bundle even after losing the original job ID.
        let validation_error = state
            .downloads
            .get_latest_job(model)
            .await
            .filter(|job| job.status == crate::downloads::DownloadJobStatus::Failed)
            .and_then(|job| job.error);
        return Ok(ModelStatusResponse {
            model,
            downloaded: false,
            valid: false,
            checked: false,
            file_bytes,
            validation_error,
        });
    }

    if !validate {
        return Ok(ModelStatusResponse {
            model,
            downloaded: true,
            valid: false,
            checked: false,
            file_bytes,
            validation_error: None,
        });
    }

    match state.transcriber.validate_model(model, model_path).await {
        Ok(valid) => Ok(ModelStatusResponse {
            model,
            downloaded: true,
            valid,
            checked: true,
            file_bytes,
            validation_error: None,
        }),
        // A timeout is not a failed validation. The load keeps running, so the
        // model stays selectable and the next refresh reports the real result.
        Err(ModelValidationError::TimedOut(duration)) => Ok(ModelStatusResponse {
            model,
            downloaded: true,
            valid: false,
            checked: false,
            file_bytes,
            validation_error: Some(format!(
                "model validation exceeded {}s; the model is still loading",
                duration.as_secs()
            )),
        }),
        Err(ModelValidationError::Failed(err)) => Ok(ModelStatusResponse {
            model,
            downloaded: true,
            valid: false,
            checked: true,
            file_bytes,
            validation_error: Some(err),
        }),
    }
}

async fn remove_partial_model_downloads(
    model_path: &FsPath,
    model: WhisperModel,
) -> Result<(), ApiError> {
    let parent = match model_path.parent() {
        Some(parent) => parent,
        None => return Ok(()),
    };
    let filename = match model_path.file_name().and_then(|name| name.to_str()) {
        Some(filename) => filename,
        None => return Ok(()),
    };
    let prefix = format!("{filename}.");

    let mut entries = match tokio::fs::read_dir(parent).await {
        Ok(entries) => entries,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        Err(err) => {
            return Err(ApiError::internal(
                "model_delete_failed",
                format!(
                    "failed to inspect model directory for '{}': {err}",
                    model.as_slug()
                ),
            ));
        }
    };

    while let Some(entry) = entries.next_entry().await.map_err(|err| {
        ApiError::internal(
            "model_delete_failed",
            format!(
                "failed to enumerate partial model downloads for '{}': {err}",
                model.as_slug()
            ),
        )
    })? {
        let file_name = match entry.file_name().to_str() {
            Some(value) => value.to_string(),
            None => continue,
        };

        if !file_name.starts_with(&prefix)
            || !(file_name.ends_with(".download") || file_name.ends_with(".download.validator"))
        {
            continue;
        }

        let partial_path = entry.path();
        match tokio::fs::remove_file(&partial_path).await {
            Ok(_) => {}
            Err(err) if err.kind() == ErrorKind::NotFound => {}
            Err(err) => {
                return Err(ApiError::internal(
                    "model_delete_failed",
                    format!(
                        "failed to delete partial model file '{}' for '{}': {err}",
                        partial_path.display(),
                        model.as_slug()
                    ),
                ));
            }
        }
    }

    Ok(())
}

fn map_transcription_error(model: WhisperModel, mode: ComputeMode, error: String) -> ApiError {
    let lower = error.to_ascii_lowercase();

    // Match the engine's exact abort messages, not a substring: a device id or
    // model path that happens to contain "timed out" must stay a 400.
    if lower.starts_with("inference timed out") {
        // The engine's message carries the bound. What it cannot say is which
        // model ran out of it or what the person can do about it, and a bare
        // "timed out" sends them to support instead of to the settings that fix
        // it. The prefix stays because the desktop matches on it and the error
        // code stays `inference_timeout`; the 504 status comes from the
        // constructor, not from the text.
        let device = model.fallback_device_label(mode);
        let on_cpu = model.runs_on_cpu_only() || mode == ComputeMode::Cpu;
        let advice = match model.smaller_whisper_sibling() {
            Some(smaller) => format!(
                "run the smaller '{smaller}' model, or switch transcription to a cloud provider"
            ),
            None if on_cpu => {
                "switch transcription to a cloud provider, or use a machine with a faster CPU"
                    .to_string()
            }
            None => "switch transcription to a cloud provider".to_string(),
        };
        return ApiError::gateway_timeout(
            "inference_timeout",
            format!(
                "{error} on model '{}'. Local inference on the {device} did not finish within the limit: {advice}.",
                model.as_slug()
            ),
        );
    }
    if lower.starts_with("inference cancelled") {
        return ApiError::client_closed("inference_cancelled", error);
    }

    if lower.contains("sample")
        || lower.contains("language")
        || lower.contains("prompt")
        || lower.contains("session")
    {
        ApiError::bad_request("invalid_transcription_request", error)
    } else if lower.contains("device") {
        ApiError::bad_request("invalid_device", error)
    } else if lower.contains("model") && lower.contains("failed") {
        ApiError::not_found(
            "model_not_downloaded",
            format!(
                "model '{}' is not downloaded; call /v1/models/{}/download first",
                model.as_slug(),
                model.as_slug()
            ),
        )
    } else {
        ApiError::internal("transcription_failed", error)
    }
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use tower::util::ServiceExt;

    use crate::config::SidecarConfig;

    use super::*;

    #[tokio::test]
    async fn a_timeout_names_the_model_and_the_two_ways_out() {
        use axum::response::IntoResponse;

        let response = map_transcription_error(
            WhisperModel::Tiny,
            ComputeMode::Cpu,
            "inference timed out after 75000ms".to_string(),
        )
        .into_response();

        assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("timeout body");
        let body = String::from_utf8(body.to_vec()).expect("utf8 body");
        assert!(body.contains("inference_timeout"), "{body}");
        // The bound alone leaves the reader with nothing to change.
        assert!(body.contains("75000ms"), "{body}");
        assert!(body.contains("'tiny'"), "{body}");
        assert!(body.contains("on the CPU"), "{body}");
        assert!(body.contains("faster CPU"), "{body}");
        // Tiny is the smallest local model, so a smaller one is impossible
        // advice and the message must not offer it.
        assert!(!body.contains("smaller"), "{body}");
        assert!(body.contains("cloud provider"), "{body}");
    }

    #[tokio::test]
    async fn a_timeout_on_a_larger_model_names_the_one_below_it() {
        use axum::response::IntoResponse;

        let response = map_transcription_error(
            WhisperModel::Base,
            ComputeMode::Cpu,
            "inference timed out after 75000ms".to_string(),
        )
        .into_response();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("timeout body");
        let body = String::from_utf8(body.to_vec()).expect("utf8 body");
        assert!(body.contains("'tiny'"), "{body}");
        assert!(body.contains("cloud provider"), "{body}");
    }

    #[tokio::test]
    async fn a_gpu_timeout_names_the_gpu_and_no_cpu() {
        use axum::response::IntoResponse;

        let response = map_transcription_error(
            WhisperModel::Tiny,
            ComputeMode::Gpu,
            "inference timed out after 75000ms".to_string(),
        )
        .into_response();

        assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("timeout body");
        let body = String::from_utf8(body.to_vec()).expect("utf8 body");
        // The GPU engine reports the same text, so a CPU sentence here would
        // name hardware that never ran and send the reader to the wrong fix.
        assert!(body.contains("on the GPU"), "{body}");
        assert!(!body.contains("CPU"), "{body}");
        assert!(body.contains("cloud provider"), "{body}");
    }

    #[tokio::test]
    async fn an_onnx_timeout_in_a_gpu_sidecar_names_the_cpu() {
        use axum::response::IntoResponse;

        // The ONNX engines run on the CPU even in the GPU sidecar, so `mode`
        // alone would blame a GPU that never ran and drop the faster-CPU fix.
        let response = map_transcription_error(
            WhisperModel::ParakeetTdt06B,
            ComputeMode::Gpu,
            "inference timed out after 75000ms".to_string(),
        )
        .into_response();

        assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("timeout body");
        let body = String::from_utf8(body.to_vec()).expect("utf8 body");
        assert!(body.contains("on the CPU"), "{body}");
        assert!(body.contains("faster CPU"), "{body}");
        assert!(!body.contains("GPU"), "{body}");
    }

    #[tokio::test]
    async fn a_replayed_timeout_is_not_expanded_twice() {
        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry
            .create(
                crate::streaming_sessions::BufferedTranscriptionSessionInput {
                    model: WhisperModel::Tiny,
                    sample_rate: 16_000,
                    language: None,
                    initial_prompt: None,
                    device_id: None,
                    hallucination_filter_enabled: false,
                },
            )
            .await;
        assert!(matches!(
            registry.take_for_finalize(session_id).await,
            Some(FinalizeClaim::Run(..))
        ));

        // What the first request answers and records is one mapping of the
        // engine's message.
        let first = map_transcription_error(
            WhisperModel::Tiny,
            ComputeMode::Cpu,
            "inference timed out after 75000ms".to_string(),
        );
        let answer = first.message().to_string();
        registry.fail(session_id, first).await;

        let Some(FinalizeClaim::Complete(Err(replayed))) =
            registry.take_for_finalize(session_id).await
        else {
            panic!("expected the recorded failure to replay");
        };
        assert_eq!(
            replayed.message(),
            answer,
            "a replay returns the recorded message, not a second expansion of it"
        );
        assert_eq!(
            replayed.message().matches("Local inference on the").count(),
            1,
            "the advice appears once: {}",
            replayed.message()
        );
    }

    #[tokio::test]
    async fn dropping_the_cancel_guard_cancels_the_inference() {
        let cancel = InferenceCancel::default();
        {
            let _guard = CancelOnDrop::new(cancel.clone());
        }
        assert!(cancel.is_cancelled());
    }

    #[tokio::test]
    async fn a_dropped_finalize_releases_its_session_and_wakes_waiters() {
        use axum::response::IntoResponse;

        use crate::streaming_sessions::BufferedTranscriptionSessionInput;

        let registry = TranscriptionSessionRegistry::default();
        let session_id = registry
            .create(BufferedTranscriptionSessionInput {
                model: WhisperModel::Tiny,
                sample_rate: 16_000,
                language: None,
                initial_prompt: None,
                device_id: None,
                hallucination_filter_enabled: false,
            })
            .await;
        let Some(FinalizeClaim::Run(_, cancel)) = registry.take_for_finalize(session_id).await
        else {
            panic!("expected a run claim");
        };
        let Some(FinalizeClaim::Wait(receiver)) = registry.take_for_finalize(session_id).await
        else {
            panic!("expected a wait claim");
        };

        {
            let _guard = CancelOnDrop::for_session(cancel.clone(), registry.clone(), session_id);
        }

        let result = receiver.await.expect("waiter must be notified");
        assert!(result.is_err());
        assert!(cancel.is_cancelled());
        match registry.take_for_finalize(session_id).await {
            Some(FinalizeClaim::Complete(Err(error))) => {
                assert!(error.message().contains("cancelled"));
                assert_eq!(
                    error.into_response().status().as_u16(),
                    499,
                    "a replayed cancellation keeps the client-closed status instead of becoming a 500"
                );
            }
            _ => panic!("expected the cancelled outcome to be replayable"),
        }
    }

    #[test]
    fn transcription_requests_keep_filter_defaults_and_opt_out() {
        for flag in [None, Some(false), Some(true)] {
            let mut payload = serde_json::json!({
                "model": "tiny", "samples": [0.0], "sampleRate": 16000,
            });
            if let Some(enabled) = flag {
                payload["hallucinationFilterEnabled"] = serde_json::json!(enabled);
            }
            let batch: TranscribeRequest = serde_json::from_value(payload.clone()).unwrap();
            let stream: CreateTranscriptionSessionRequest =
                serde_json::from_value(payload).unwrap();
            assert_eq!(batch.hallucination_filter_enabled, flag.unwrap_or(true));
            assert_eq!(stream.hallucination_filter_enabled, flag.unwrap_or(true));
        }
    }

    fn test_state() -> AppState {
        let temp_dir =
            std::env::temp_dir().join(format!("rust-transcription-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).expect("failed to create temp dir");

        AppState::new(SidecarConfig {
            mode: ComputeMode::Cpu,
            host: "127.0.0.1".parse().expect("valid ip"),
            port: 0,
            models_dir: temp_dir,
        })
        .expect("failed to build app state")
    }

    #[tokio::test]
    async fn health_endpoint_returns_mode() {
        let app = create_router(test_state());
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn status_endpoint_rejects_unknown_model() {
        let app = create_router(test_state());
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/v1/models/nano/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn status_endpoint_reports_missing_model() {
        let app = create_router(test_state());
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/v1/models/tiny/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn invalid_complete_onnx_bundle_is_removed_before_retry() {
        let state = test_state();
        let model = WhisperModel::ParakeetCtc06B;
        let model_dir = state.config.models_dir.join(model.as_slug());
        tokio::fs::create_dir_all(&model_dir).await.unwrap();
        tokio::fs::write(model_dir.join("model_int8.onnx"), b"not a valid ONNX graph")
            .await
            .unwrap();
        tokio::fs::write(model_dir.join("model_int8.onnx_data"), b"corrupt weights")
            .await
            .unwrap();
        tokio::fs::write(model_dir.join("tokenizer.json"), b"{}")
            .await
            .unwrap();

        let invalid = read_model_status(&state, model, true).await.unwrap();
        assert_eq!(
            invalid.file_bytes,
            Some(
                b"not a valid ONNX graph".len() as u64
                    + b"corrupt weights".len() as u64
                    + b"{}".len() as u64
            )
        );
        assert!(invalid.downloaded);
        assert!(!invalid.valid);
        assert!(invalid.validation_error.is_some());

        remove_invalid_onnx_bundle_before_download(&state, model)
            .await
            .unwrap();
        let retry_artifacts = model
            .artifact_set()
            .into_iter()
            .map(|(name, _, _)| {
                let destination = model.artifact_path(&state.config.models_dir, name);
                assert!(!destination.exists(), "invalid artifact was not removed");
                DownloadArtifact::new(format!("http://127.0.0.1:0/{name}"), destination)
            })
            .collect();
        let retry = state
            .downloads
            .start_or_get_active(model, retry_artifacts, state.http_client.clone())
            .await
            .unwrap();
        assert_eq!(retry.status, crate::downloads::DownloadJobStatus::Pending);
    }

    #[tokio::test]
    async fn devices_endpoint_returns_ok() {
        let app = create_router(test_state());
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/v1/devices")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn delete_endpoint_handles_missing_model() {
        let app = create_router(test_state());
        let response = app
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/v1/models/tiny")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn pause_and_cancel_active_return_not_found_when_no_job() {
        let state = test_state();
        let app = create_router(state);
        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/models/tiny/download/pause")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}
