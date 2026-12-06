# Whisper inference bounds for #435

Date: 2026-12-01
Issue: #435
PR: #443

## Deadline budget

The sidecar defaults to 75 seconds. The desktop outer bound is 90 seconds, so
15 seconds cover model download, HTTP, JSON and the desktop's post-processing.
A second finalize request joins the running one and waits 80 seconds, five
seconds past the owner's deadline. The owner's result or error reaches the
waiter before the waiter gives up.

## Thread count

The default is the physical core count, clamped to 1 through 4. The
`RUST_TRANSCRIPTION_INFERENCE_THREADS` variable still overrides it.
`available_parallelism` reports logical CPUs. On the 2 physical core, 4 thread
benchmark host, Base took 5238 ms at 2 threads and 5775 ms at 4, so 4
oversubscribed the host. Linux reads `/proc/cpuinfo`, macOS runs
`sysctl -n hw.physicalcpu`, Windows calls `GetLogicalProcessorInformationEx`,
and any failure falls back to the logical count.

## Context cache

The cache holds two whisper contexts in least-recently-used order.
`RUST_TRANSCRIPTION_CONTEXT_CACHE_SIZE` clamps to 1 or 2. The previous
`HashMap` evicted an arbitrary key, so loading a third model could evict the
model the next request needed.

## Finalize idempotency

A finished finalize is replayable for 2 minutes. A retry gets the same result
or the same error instead of `session_not_found`. A request that arrives while
the first one runs joins it through a `oneshot` channel instead of starting a
second native run. The desktop sends at most one retry, so 2 minutes covers it.

## Cancellation on disconnect

The handler owns a guard that sets the inference abort flag when the future is
dropped. Axum drops the future when the client disconnects. A `spawn_blocking`
task keeps running after its future is gone, so without the guard a crashed
client leaves native inference running. For a finalize, the guard also removes
the in-flight entry and wakes joined requests with a cancelled error.

## Model validation timeout

`validate_model` returns `ModelValidationError::TimedOut` after 30 seconds. The
status endpoint reports `valid: false` and `checked: false`, and keeps the
model selectable. The native load continues in the background and the next
refresh reports the real result. The previous code marked a slow model invalid
and could disable a usable model on a slow disk.

## ONNX limitation

The `ort` crate exposes `RunOptions::terminate`, but `parakeet-rs`, `canary-rs`
and `sherpa-onnx` do not accept `RunOptions` or expose their session, so the
sidecar cannot set the flag. The ONNX path checks the abort callback before it
waits for the model lock, after it holds the lock, and before the run. A run
that has started is not interrupted. The request returns 504 at the deadline
and the native run continues holding that model's lock until it finishes.
Future work can extend the wrappers to accept `RunOptions` and set terminate
from a watchdog.

## Evidence

- `cargo test --locked --offline` passed 98 library tests, 5 build tests and 7
  integration tests. Six model-download tests were ignored.
- `cargo clippy --locked --offline -- -D warnings` passed.
- `cargo fmt --check` passed.
- The Windows-gated physical core code is compiled by the
  `Rust (Windows-gated code)` job and exercised by
  `physical_core_count_reports_a_positive_count_or_none` in the
  `Test Rust Transcription (Windows)` job. No Windows host was available for a
  manual run.
- The thread benchmark is in `docs/decisions/435-whisper-thread-benchmark.md`.
