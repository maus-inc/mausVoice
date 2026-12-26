# rust_transcription

Rust sidecar service for local speech transcription in mausVoice. It runs
whisper.cpp GGML models (Whisper Tiny through Large v3), ONNX Runtime models
(NVIDIA Parakeet CTC/TDT 0.6B and Canary 1B), and SenseVoice via sherpa-onnx.

The desktop app starts this process on an ephemeral loopback port. Standalone
defaults are `127.0.0.1:7771` (CPU) and `:7772` (GPU). Session "streaming" is
chunked Float32 upload plus in-memory buffering; inference runs at **finalize**,
not per chunk. Idle sessions expire after ~10 minutes.

See [Rust transcription sidecar](https://maus-inc.github.io/mausVoice/docs/development/transcription-sidecar/).

It exposes one REST interface for both CPU and GPU binaries:

- `POST /v1/models/{model}/download`
- `GET /v1/models/{model}/download/{jobId}`
- `DELETE /v1/models/{model}`
- `GET /v1/models/{model}/status`
- `GET /v1/devices`
- `POST /v1/transcriptions`
- `POST /v1/transcriptions/sessions`
- `POST /v1/transcriptions/sessions/{sessionId}/chunks`
- `POST /v1/transcriptions/sessions/{sessionId}/finalize`
- `DELETE /v1/transcriptions/sessions/{sessionId}`

Supported models:

- Whisper (whisper.cpp / GGML): `tiny`, `base`, `small`, `medium`, `large`, `turbo`
- NVIDIA ONNX: `parakeet-ctc-0.6b`, `parakeet-tdt-0.6b`, `canary-1b`
- sherpa-onnx: `sense-voice` (aliases `sensevoice`, `sense_voice`)

## Build

From repository root:

```bash
cargo build --manifest-path packages/rust_transcription/Cargo.toml --release --bin rust-transcription-cpu
cargo build --manifest-path packages/rust_transcription/Cargo.toml --release --bin rust-transcription-gpu --features gpu,gpu-metal   # macOS
cargo build --manifest-path packages/rust_transcription/Cargo.toml --release --bin rust-transcription-gpu --features gpu,gpu-vulkan  # Linux/Windows
```

### CPU baseline for shipped builds

CI and release builds pass `packages/rust_transcription/cmake/{linux,macos,windows}-ci-toolchain.cmake`
to CMake. Those files pin ggml to an AVX plus F16C baseline, the level Intel Ivy Bridge and AMD
Piledriver introduced in 2012. `GGML_NATIVE=OFF` alone is not portable: ggml then enables AVX2, BMI2,
FMA and F16C, MSVC compiles ggml with `/arch:AVX2`, and this static build has no runtime dispatch
between instruction-set variants. A binary built that way dies with an illegal instruction on every
CPU older than Intel Haswell or AMD Excavator.

The Windows file also includes `cmake/msvc-f16c.cmake` through `CMAKE_PROJECT_INCLUDE`. ggml declares
`GGML_F16C` only for non-MSVC compilers, and with AVX2 pinned off `__AVX2__` is undefined, so `__F16C__`
never appears and MSVC builds the scalar conversion path. The hook defines it for the whole project,
which is why a Visual Studio build of the shipped toolchain emits `vcvtph2ps` instead of a bit-twiddle
loop. The flag has to reach the compiler as a definition rather than a cache variable, because the
Visual Studio generator ignores `CMAKE_C_FLAGS` and `CMAKE_C_FLAGS_INIT` set from a toolchain file.

F16C is worth requiring on its own. Whisper's weights are f16, so every dot product converts them,
and without F16C ggml converts one element at a time with a scalar bit-twiddle. Measured on a 2 core,
4 thread host against an otherwise identical release build, turning F16C on took Tiny on a 2.8 s clip
from 7.50 s to 1.08 s, Tiny on a 40.7 s clip from 18.96 s to 2.91 s, and Base on a 2.8 s clip from
18.33 s to 2.31 s. Leaving it off is what made local dictation miss the finalization bound on
otherwise capable CPUs.

`src/cpu_requirements.rs` checks for AVX and F16C before the sidecar binds its socket, so a CPU below
the baseline produces one explicit startup error that names the missing instruction instead of a
process that disappears mid-request. A
host without both can still run a sidecar that was compiled for it, which is what a local build on
that host produces, because local builds leave ggml on the native defaults. That pairing needs
`RUST_TRANSCRIPTION_ALLOW_UNSUPPORTED_CPU=1`, since the startup check cannot tell the two builds
apart. Hosts with both need nothing set.

## Run

CPU sidecar:

```bash
cargo run --manifest-path packages/rust_transcription/Cargo.toml --bin rust-transcription-cpu
```

GPU sidecar:

```bash
cargo run --manifest-path packages/rust_transcription/Cargo.toml --bin rust-transcription-gpu --features gpu,gpu-metal   # macOS
cargo run --manifest-path packages/rust_transcription/Cargo.toml --bin rust-transcription-gpu --features gpu,gpu-vulkan  # Linux/Windows
```

If GPU runtime is not available, the GPU binary exits with a non-zero code.

## Environment

- `RUST_TRANSCRIPTION_HOST` (default `127.0.0.1`)
- `RUST_TRANSCRIPTION_PORT` (default CPU `7771`, GPU `7772`)
- `RUST_TRANSCRIPTION_MODELS_DIR` (default `./models`)
- `RUST_TRANSCRIPTION_MODEL_URL_TINY`
- `RUST_TRANSCRIPTION_MODEL_URL_BASE`
- `RUST_TRANSCRIPTION_MODEL_URL_SMALL`
- `RUST_TRANSCRIPTION_MODEL_URL_MEDIUM`
- `RUST_TRANSCRIPTION_MODEL_URL_LARGE`
- `RUST_TRANSCRIPTION_MODEL_URL_TURBO`

## API

### `POST /v1/models/{model}/download`

Starts model download, or returns the active job for that model.

Response:

```json
{
  "jobId": "uuid",
  "model": "tiny",
  "status": "pending",
  "bytesDownloaded": 0,
  "totalBytes": null,
  "progress": null,
  "error": null
}
```

## Integration Tests

Fast binary-level integration test:

```bash
cargo test --manifest-path packages/rust_transcription/Cargo.toml --test sidecar_integration
```

Full end-to-end test (downloads tiny model and transcribes `packages/rust_transcription/assets/test.wav`):

```bash
cargo test --manifest-path packages/rust_transcription/Cargo.toml --test sidecar_integration -- --ignored
```

### `GET /v1/models/{model}/download/{jobId}`

Returns download progress.

### `DELETE /v1/models/{model}`

Deletes a downloaded model file (and any partial download fragments) if no
active download is running for that model.

### `GET /v1/models/{model}/status?validate=true`

Returns whether model file exists and whether Whisper can load it.

Response:

```json
{
  "model": "tiny",
  "downloaded": true,
  "valid": true,
  "fileBytes": 78000000,
  "validationError": null
}
```

### `GET /v1/devices`

Returns available compute devices for the running sidecar mode.

- CPU sidecar: returns CPU devices (typically one device: `cpu:0`).
- GPU sidecar: returns available GPU backend devices (`gpu:{index}`), including Metal on macOS and Vulkan where available.

Response:

```json
{
  "devices": [
    {
      "id": "cpu:0",
      "name": "CPU"
    }
  ]
}
```

### `POST /v1/transcriptions`

Request:

```json
{
  "model": "tiny",
  "samples": [0.01, -0.02],
  "sampleRate": 16000,
  "language": "en",
  "initialPrompt": "Glossary: mausVoice",
  "deviceId": "cpu:0"
}
```

`deviceId` is optional. If omitted, the sidecar uses the first available device from `GET /v1/devices`.

Response:

```json
{
  "text": "transcribed text",
  "model": "tiny",
  "inferenceDevice": "CPU",
  "durationMs": 385
}
```

### `POST /v1/transcriptions/sessions`

Creates a buffered transcription session for chunked audio upload.

Request:

```json
{
  "model": "tiny",
  "sampleRate": 16000,
  "language": "en",
  "initialPrompt": "Glossary: mausVoice",
  "deviceId": "cpu:0"
}
```

Response:

```json
{
  "sessionId": "uuid"
}
```

### `POST /v1/transcriptions/sessions/{sessionId}/chunks`

Uploads one audio chunk as raw little-endian `Float32` bytes (`Content-Type: application/octet-stream`).

Response:

```json
{
  "receivedSamples": 1600,
  "bufferedSamples": 6400
}
```

### `POST /v1/transcriptions/sessions/{sessionId}/finalize`

Finalizes and transcribes all buffered samples for the session.

Response shape matches `POST /v1/transcriptions`.

### `DELETE /v1/transcriptions/sessions/{sessionId}`

Deletes a buffered transcription session (idempotent cleanup).
