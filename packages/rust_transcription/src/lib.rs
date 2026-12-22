mod api;
mod audio;
mod compute;
mod config;
mod cpu_requirements;
mod downloads;
mod errors;
mod models;
mod onnx_inference;
mod state;
mod streaming_sessions;
mod transcription;
mod voice_activation;

pub use compute::ComputeMode;
pub use models::WhisperModel;
pub use transcription::ensure_gpu_runtime_available;

use std::io::{self, Write};

use tokio::net::TcpListener;
use tracing::info;

use crate::config::SidecarConfig;
use crate::state::AppState;

pub async fn run_server(mode: ComputeMode) -> Result<(), String> {
    // Before anything allocates, binds, or loads a model: a CPU that cannot
    // execute the shipped kernels must fail here, with the reason, rather than
    // fault later while the desktop waits on a request.
    cpu_requirements::check()?;

    let config = SidecarConfig::from_env(mode)?;

    tokio::fs::create_dir_all(&config.models_dir)
        .await
        .map_err(|err| format!("failed to create models directory: {err}"))?;

    let address = config.bind_address();
    let state = AppState::new(config.clone())?;

    let listener = TcpListener::bind(&address)
        .await
        .map_err(|err| format!("failed to bind to {address}: {err}"))?;

    let bound_port = listener
        .local_addr()
        .map_err(|err| format!("failed to read bound socket address: {err}"))?
        .port();

    announce_bound_port(bound_port)?;

    // Sessions whose client never finalizes them (crash, drop, network blip)
    // would otherwise buffer audio in memory forever. Spawned only after the
    // bind succeeds: on a failed bind `run_server` returns while the sweeper
    // task (and the registry it retains) would outlive the startup attempt.
    state.transcription_sessions.spawn_sweeper();
    state.voice_activation_sessions.spawn_sweeper();

    let router = api::create_router(state);

    info!(
        mode = config.mode.as_str(),
        host = %config.host,
        port = bound_port,
        models_dir = %config.models_dir.display(),
        "rust_transcription sidecar started"
    );

    axum::serve(listener, router)
        .await
        .map_err(|err| format!("sidecar server failed: {err}"))
}

fn announce_bound_port(port: u16) -> Result<(), String> {
    let mut stdout = io::stdout();
    writeln!(stdout, "RUST_TRANSCRIPTION_BOUND_PORT={port}")
        .map_err(|err| format!("failed to write bound port announcement: {err}"))?;
    stdout
        .flush()
        .map_err(|err| format!("failed to flush bound port announcement: {err}"))
}
