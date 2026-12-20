# The ignored Rust tests, and where each one runs

Date: 2026-11-29
Branch: `feat/415-voice-activation`
Head when measured: `ca010c9d`. The count and the 52-test run below are CI
evidence on `d703665e`, job `150829621804`; the 2026-12-12 section explains why
they are not local results.

`cargo test --locked --lib` reports 55 ignored tests in
`apps/desktop/src-tauri`. None of them sits on the wake, take, or wipe path.
Fifty-two of them are the recorder ownership suite, and they run locally and in
CI through a dedicated runner rather than through `cargo test --lib`.

## The count

From the CI job `Desktop Rust Unit Tests` on `d703665e`, job `150829621804`:

```
test result: ok. 1151 passed; 0 failed; 55 ignored; 0 measured; 0 filtered out; finished in 18.43s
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

From the CI step `Run ALSA fault-injection tests` of job `150829621804` on
`d703665e`:

```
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
`wake`, `capture_health`, or `clear_local_data`. Run it from the repository
root:

```
$ grep -c "voice_activation\|wake\|capture_health\|clear_local_data" \
    apps/desktop/src-tauri/src/platform/audio_alsa_fault_tests.rs \
    apps/desktop/src-tauri/src/platform/linux/audio.rs \
    packages/rust_transcription/src/audio.rs
apps/desktop/src-tauri/src/platform/audio_alsa_fault_tests.rs:0
apps/desktop/src-tauri/src/platform/linux/audio.rs:0
packages/rust_transcription/src/audio.rs:0
```

The ignored set is the recorder's device lifecycle, not the activation feature.
The 112 `voice_activation::*` tests all run by default:

```
$ cargo test --locked --lib voice_activation
test result: ok. 112 passed; 0 failed; 0 ignored
```

## Correction and re-measurement, 2026-12-12

Head when re-measured: `d703665e`. Two things above need correcting.

**The count came from CI, not from a local `--list`.** `cargo test --locked --lib`
cannot link in this sandbox. The vendored sysroot under `/tmp/sysroot` does not
satisfy the `libpulse` symbols, so the linker fails on `pa_getpwuid_malloc`. The
authoritative number is the CI job `Desktop Rust Unit Tests` on `d703665e`, job
`150829621804`:

```
test result: ok. 1151 passed; 0 failed; 55 ignored; 0 measured; 0 filtered out; finished in 18.43s
```

That log prints every ignored case by name, so the 55 are the run's own output.

**The 55th ignore does not live in `src-tauri/src`.** A source grep finds 54
attributes, and the missing one is `commands::shared_audio::tests` in
`packages/rust_transcription/src/audio.rs:514`, pulled into the same test binary
by `#[path = "../../../../packages/rust_transcription/src/audio.rs"] mod
shared_audio;` at `apps/desktop/src-tauri/src/commands.rs:353`. Any future audit
of this number has to grep `packages/` as well.

**The timing test, run rather than quoted.** The shared audio file depends only
on `std`, so it compiles without the crate:

```
$ rustc --edition 2021 --test packages/rust_transcription/src/audio.rs -o /tmp/audio_tests
$ /tmp/audio_tests --include-ignored --test-threads=1
test result: ok. 15 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 8.34s
```

`resampling_long_input_stays_within_time_budget` passed. The earlier note that it
passes in 5.53 s holds on this head too, so the ignore is a margin against a
loaded runner rather than a broken assertion. It stays ignored, because
un-ignoring a wall-clock budget in the default suite is the same flake class the
review flagged in `apps/desktop/src/preview/PreviewApp.test.tsx`.

**The 52 recorder tests are proven by CI, not by this host.** The note above says
`scripts/ci/run-alsa-fault-tests.sh` ran here on `ca010c9d`. On this host it does
not. `cargo check --lib --tests` finishes clean in 3m 01s, and the runner's
`cargo test --locked --lib --no-run` then fails to link for the `libpulse`
reason, so the script exits with `cargo produced no test binary`. The proof for
the 52 is the CI step of the same job on `d703665e`:

```
run-alsa-fault-tests: 52 passed, 0 failed, 0 filtered out
```

The runner also swallows cargo's diagnostics, because it captures
`--message-format=json` in a command substitution, so a link failure prints only
"cargo produced no test binary". Worth fixing the next time that script is
touched.

## Correction, 2026-12-14: the suite runs here now

The 2026-12-12 section says `cargo test --locked --lib` cannot link in this
sandbox. That is no longer true, and the reason was two missing files rather than
a property of the crate.

`libpulse.so.0` carries `DT_NEEDED libpulsecommon-16.1.so`, and the vendored
sysroot keeps that file only in `usr/lib/x86_64-linux-gnu/pulseaudio/`, so the
linker could not follow the chain. After linking, the test binary stopped at
startup on `libunistring.so.2`, which the sysroot's `libpsl.so.5` needs and
neither the sysroot nor the Debian 13 host provides.

Both are fixed with the recipe recorded as gap G28 in
`engineering/sandbox-coverage-gaps.md`. On head `035f618e` plus the log-line
commit:

```
$ cargo test --locked --lib
test result: ok. 1152 passed; 0 failed; 55 ignored; 0 measured; 0 filtered out; finished in 36.29s

$ bash scripts/ci/run-alsa-fault-tests.sh
run-alsa-fault-tests: 52 passed, 0 failed, 0 filtered out
```

Both numbers match the CI job on the same head. The 52 recorder tests are now
proven on this host, not only by CI, and the earlier note about the runner
swallowing cargo's diagnostics still stands.
