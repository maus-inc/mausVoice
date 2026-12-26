---
title: "Rust transcription sidecar"
description: "Build, run, test, and integrate the buffered CPU/GPU local-transcription HTTP service (Whisper, Parakeet, Canary, SenseVoice)."
sidebar:
  order: 6
---

`packages/rust_transcription` is a standalone Axum service (`whisper-rs`, `ort`, `tokio`). It builds `rust-transcription-cpu` and feature-gated `rust-transcription-gpu` (Metal on macOS, Vulkan on Linux/Windows). The desktop launches them on ephemeral loopback ports, although standalone defaults are `127.0.0.1:7771` for CPU and `:7772` for GPU (`RUST_TRANSCRIPTION_HOST` / `RUST_TRANSCRIPTION_PORT` / `RUST_TRANSCRIPTION_MODELS_DIR`).

```bash
cargo build --manifest-path packages/rust_transcription/Cargo.toml --release --bin rust-transcription-cpu
cargo build --manifest-path packages/rust_transcription/Cargo.toml --release --bin rust-transcription-gpu --features gpu,gpu-metal
# Linux/Windows GPU:
cargo build --manifest-path packages/rust_transcription/Cargo.toml --release --bin rust-transcription-gpu --features gpu,gpu-vulkan
```

Routes cover health, device enumeration, model download/job status/delete/validation, one-shot transcription, and create/chunk/finalize/delete session operations. Session chunks are raw little-endian Float32 bytes. "Streaming" here means chunked transport and in-memory buffering: inference runs at finalization, after finite samples are resampled to 16 kHz. Idle session buffers older than ten minutes are evicted.

Model IDs are the six whisper.cpp sizes (`tiny`, `base`, `small`, `medium`, `turbo`, `large`), the three ONNX Runtime models `parakeet-ctc-0.6b`, `parakeet-tdt-0.6b`, and `canary-1b`, and the sherpa-onnx **SenseVoice** model (`sense-voice`, aliases `sensevoice`, `sense_voice`). SenseVoice is a multilingual INT8 checkpoint (~226 MB, `model.int8.onnx` + `tokens.txt`) with automatic language detection and no punctuation. Whisper URLs default to the repositories recorded in `models.rs` and can be overridden with `RUST_TRANSCRIPTION_MODEL_URL_<ID>`. ONNX and SenseVoice artifact URLs are pinned to immutable revisions and verified where upstream SHA-256 digests are available; they intentionally cannot be overridden at runtime. Host, port, and model directory also have environment overrides. Never bind the desktop-managed service to a public interface.

Whisper finalize requests run against a 75 second inference deadline (`RUST_TRANSCRIPTION_INFERENCE_TIMEOUT_MS`, clamped to 1 second through 10 minutes). When it fires, whisper's abort callback stops inference between graph steps and the route returns status 504 with code `inference_timeout`, which the desktop does not retry. The 504 names the model, the device that ran it and the two ways out. ONNX models (Parakeet, Canary and SenseVoice) always run on the CPU here, so their timeouts say CPU even in the GPU sidecar. A retry inside the replay window returns the same status, code and message the first request answered with. Deleting a session that is already running Whisper inference sets the same cancel flag, so a client that stops waiting does not leave native inference running. A finalize that observes that flag returns 499 with code `inference_cancelled`. `RUST_TRANSCRIPTION_INFERENCE_THREADS` overrides the whisper decoder thread count (1 through 4) for benchmarking older CPUs. `python packages/rust_transcription/benchmark.py <wav> --model tiny --threads 1,2,4 --json report.json` runs the same audio and model once per thread count and records the stage timings, whisper's encoder and decoder split, CPU use, peak memory, available memory and system information. The script sets `RUST_TRANSCRIPTION_PRINT_TIMINGS`, which makes the sidecar print whisper's encoder, decoder and total timings. Model validation reuses the inference context cache, and a model status reports `downloaded` for file presence and `checked` for whether validation ran. `valid` is true only when a validation pass succeeded, so a list request with `validate=false` returns `checked: false` and `valid: false`. A successful Whisper inference logs `device_ms`, `context_ms`, `state_ms`, and `inference_ms` at info level. Parakeet, Canary and SenseVoice requests run through the ONNX or sherpa-onnx branch, which checks the inference deadline and the cancel flag before the runtime call and again after it returns. ONNX Runtime inference itself is not interruptible, so a delete that lands during inference is observed once the call returns. The thread override and the Whisper timing log remain Whisper-only.

Run the binary-level integration suite with:

```bash
cargo test --manifest-path packages/rust_transcription/Cargo.toml \
  --test sidecar_integration -- --nocapture --test-threads=1
```

Add `--ignored` to run the full fixture transcription that downloads Tiny. Unit tests cover routing/session behavior separately. If the API changes, update the Rust README, desktop facade/client under `apps/desktop/src/sidecars/`, fallback behavior, and integration test together.
