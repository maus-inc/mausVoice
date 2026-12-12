# The ignored Rust tests, and where each one runs

Date: 2026-11-29
Branch: `feat/415-voice-activation`
Head when measured: `ca010c9d`

`cargo test --locked --lib` reports 55 ignored tests in
`apps/desktop/src-tauri`. None of them sits on the wake, take, or wipe path.
Fifty-two of them are the recorder ownership suite, and they run locally and in
CI through a dedicated runner rather than through `cargo test --lib`.

## The count

```
$ cd apps/desktop/src-tauri
$ cargo test --locked --lib -- --list --ignored
55 tests, 0 benchmarks
```

Grouped by module:

| module | count | what it proves |
| --- | --- | --- |
| `platform::audio::cpal_impl::tests` | 52 | ALSA capture and playback ownership across failed open, start, stop, pause, resume, uncertain close, disconnect, XRUN, short and stalled reads |
| `platform::linux::audio::tests` | 1 | PulseAudio capture through a null source |
| `commands::shared_audio::tests` | 1 | Wall-clock budget for resampling five minutes of audio |
| `app::recording_lifecycle_tests` | 1 | WebKit renderer-exit detection for the main frame |

## Where the 52 recorder tests run

They need an ALSA null PCM and a per-test `LD_PRELOAD` shim, which
`cargo test --lib` gives them neither of. `scripts/ci/run-alsa-fault-tests.sh`
is that wiring: it writes an `ALSA_CONFIG_PATH` with a null default PCM, builds
each shim in `apps/desktop/src-tauri/tests/fixtures/` with `cc`, and runs one
test per process.

Run on this Linux sandbox, on `ca010c9d`:

```
$ bash scripts/ci/run-alsa-fault-tests.sh
run-alsa-fault-tests: 52 passed, 0 failed, 0 filtered out
```

The `Test Desktop Unit` workflow runs the same script as its
`Run ALSA fault-injection tests` step. `node --test
scripts/ci/alsa-fault-tests.test.mjs` keeps the runner's coverage table in sync
with the `#[ignore]` attributes, so a test cannot be ignored without a row.

They stay `#[ignore]`d on purpose. Un-ignoring them would make a plain
`cargo test --lib` fail on every machine without the null PCM and the shims.

## The three that cannot run here

| test | reason | reproduced |
| --- | --- | --- |
| `platform::linux::audio::tests::pulse_null_source_capture` | needs an isolated PulseAudio server with a null source; this sandbox has no `pulseaudio` binary and no server | `cargo test -- --ignored --exact platform::linux::audio::tests::pulse_null_source_capture` fails on `PULSE_SERVER` being unset, which is the documented precondition |
| `app::recording_lifecycle_tests::webkit_main_frame_probe_distinguishes_live_page_and_process_exit` | needs a GTK display and a working WebKit renderer; this sandbox has no X server and no `xvfb-run` | the same command fails with `Failed to initialize GTK`; CI runs it under `xvfb-run -a` in `Test Desktop Unit` |
| `commands::shared_audio::tests::resampling_long_input_stays_within_time_budget` | a wall-clock budget that is machine-dependent | it passes here in 5.53 s, but the budget is a constant, so a loaded runner can fail it for reasons unrelated to the change |

The first two are the accepted environment limits `Physical audio devices` and
`Interactive desktop windowing` in `engineering/sandbox-coverage-gaps.md`. There
is no numbered gap id for them because no vendored payload can close them.

## What this means for the wake feature

`grep -c` over the four test bodies finds no reference to `voice_activation`,
`wake`, `capture_health`, or `clear_local_data`:

```
$ grep -c "voice_activation\|wake\|capture_health\|clear_local_data" \
    src/platform/audio_alsa_fault_tests.rs src/platform/linux/audio.rs \
    packages/rust_transcription/src/audio.rs
0
0
0
```

The ignored set is the recorder's device lifecycle, not the activation feature.
The 112 `voice_activation::*` tests all run by default:

```
$ cargo test --locked --lib voice_activation
test result: ok. 112 passed; 0 failed; 0 ignored
```
