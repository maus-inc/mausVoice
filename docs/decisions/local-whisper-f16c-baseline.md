# The shipped Whisper baseline requires F16C, and that is the speed fix

Date: 2026-12-21
Status: accepted

## Context

Issue #515 reports local CPU Whisper stalling past 90 s on short phrases on a
four-thread Intel laptop with AVX and no AVX2. The shipped sidecar pinned ggml to
an AVX-only baseline in `packages/rust_transcription/cmake/*-ci-toolchain.cmake`
so the static binary would run on Intel Sandy Bridge and AMD Bulldozer from
2011. The obvious suspects were the thread default and whisper.cpp's
temperature fallback, which retries a window up to six times.

Neither survived measurement.

## Measurements

Release build, this 2 physical core, 4 logical core host, `test.wav` is 2.8 s of
speech, `audio.wav` is 40.7 s. Each figure is the median of three interleaved
runs of one request through the sidecar's HTTP session API.

| build | model | clip | time |
| --- | --- | --- | --- |
| AVX-only (shipped) | Tiny | 2.8 s | 7.50 s |
| AVX plus F16C | Tiny | 2.8 s | 1.08 s |
| AVX-only (shipped) | Tiny | 40.7 s | 18.96 s |
| AVX plus F16C | Tiny | 40.7 s | 2.91 s |
| AVX-only (shipped) | Base | 2.8 s | 18.33 s |
| AVX plus F16C | Base | 2.8 s | 2.31 s |

Thread count on the shipped AVX-only build, same host and clip: 1 thread 14.37 s,
2 threads 7.47 s, 3 threads 8.15 s, 4 threads 8.94 s. The physical core default
was already the best choice there. On the F16C build the curve is flat from 2 to
4 threads (1.08 s, 1.02 s, 0.99 s), so the default stays as it is.

The temperature fallback, whisper.cpp's default increment of 0.2 against an
increment of 0, measured 7.76 s against 7.66 s on the same clip. The retries are
not what costs the time.

## Cause

Whisper's weights are f16. Every dot product converts them, and without F16C ggml
converts one element at a time with a scalar bit-twiddle instead of the hardware
`vcvtph2ps` path. The decoder is the whole cost of a short dictation, so the
missing conversion instruction multiplies it by roughly seven. F16C arrived with
Intel Ivy Bridge and AMD Piledriver in 2012, one generation after the baseline
the toolchain files were written for.

## Decision

`GGML_F16C ON` in the Linux, macOS and Windows x86-64 toolchain files. The
Windows ARM64 file is unaffected. `src/cpu_requirements.rs` now requires AVX and
F16C before the socket binds, so a Sandy Bridge or Bulldozer CPU is refused with
a message that names the instruction it lacks instead of faulting mid-request.
The message reports the gap rather than the baseline, because a Sandy Bridge CPU
has AVX and was previously told it lacked AVX as well.

The floor moves from Sandy Bridge and Bulldozer, January and October 2011, to Ivy
Bridge and Piledriver, April and October 2012. Every Intel Mac that runs a
supported macOS release already has F16C. Apple silicon builds use the ARM64
toolchain and are unaffected by this decision.

## What was rejected

Raising the thread default to four logical CPUs. It was 19 percent slower on the
shipped build and 8 percent faster on the F16C build, so it bought nothing once
the real cause was fixed.

Removing whisper.cpp's temperature fallback. It saved 0.1 s, inside noise, and it
changes the transcript text, so it would have traded output quality for nothing.

## Follow-up

A CPU with AVX and no F16C is now refused rather than served slowly. Serving both
would need runtime dispatch between ggml variants, which is `GGML_BACKEND_DL`
plus shipping every variant, or two sidecar binaries selected at startup. That is
a packaging change across three platforms and is not part of this fix.

## Reproduction on 2026-12-22

Both variants were rebuilt from this tree and the flag was read back from the
CMake cache rather than trusted from the directory name. `GGML_AVX:BOOL=ON` and
`GGML_F16C:BOOL=ON` for the shipped toolchain,
`GGML_F16C:BOOL=OFF` for the comparison copy of
`cmake/linux-ci-toolchain.cmake`.

    CMAKE_TOOLCHAIN_FILE=$PWD/packages/rust_transcription/cmake/linux-ci-toolchain.cmake \
      CARGO_TARGET_DIR=target/f16c cargo build --locked --release \
      --manifest-path packages/rust_transcription/Cargo.toml --bin rust-transcription-cpu
    sed 's/set(GGML_F16C ON/set(GGML_F16C OFF/' \
      packages/rust_transcription/cmake/linux-ci-toolchain.cmake \
      > target/linux-nof16c-toolchain.cmake
    CMAKE_TOOLCHAIN_FILE=$PWD/target/linux-nof16c-toolchain.cmake \
      CARGO_TARGET_DIR=target/nof16c cargo build --locked --release \
      --manifest-path packages/rust_transcription/Cargo.toml --bin rust-transcription-cpu

Each server ran with `RUST_TRANSCRIPTION_MODELS_DIR` pointing at `ggml-tiny.bin`
and `ggml-base.bin`. The request is the sidecar's own HTTP session API, the same
one the desktop calls: create a session, append 8 s of 44.1 kHz float32 audio
from `apps/desktop/test/assets/transcript-0.wav`, finalize, read `text`.

| build | model | clip | finalize time |
| --- | --- | --- | --- |
| AVX plus F16C | Tiny | 8 s | 2.08 s |
| AVX only | Tiny | 8 s | 15.35 s |
| AVX plus F16C | Base | 8 s | 3.10 s |
| AVX only | Base | 8 s | 19.26 s |

That is 7.4x on Tiny and 6.2x on Base on a 4 core sandbox, the same direction
and close to the 6.9x and 7.9x recorded above on a different clip set.

The runtime proof that the shipped baseline actually transcribes is separate
from the timing, and the same fixture run through two different drivers shows
why the flags have to be read back instead of inferred. A hand-written HTTP
driver on the F16C build took 22.8 s for the full clip and the same driver on
the F16C OFF build took the same 22.8 s, because the driver's chunk pacing
dominated. `apps/desktop/test/integration/local-sidecar.real.test.ts` removes
that noise by exercising the desktop's own client: 3.07 s on the F16C build
against 18.82 s with F16C OFF, same clip, same machine, same asserted
transcript. The F16C release build took all 44.1 s of the fixture in 12
streamed chunks and returned a transcript of the passage the fixture speaks, which
the test asserts by phrase rather than by storing the text here.

The shipped Linux artifact was disassembled to confirm the baseline is the one
that reaches a user rather than only the one in the cache. The `rust-transcription-cpu`
binary inside `mausVoice_0.1.6_amd64.deb` carries 32 `vcvtph2ps`, and 22 of them
sit in ggml kernels, 12 in `ggml_compute_forward_flash_attn_ext`, 8 in
`ggml_vec_dot_f16` and 2 in `ggml_cpu_fp16_to_fp32`. The remaining 10 belong to
onnxruntime, which dispatches on CPUID at run time. FMA does not appear in any
ggml or whisper symbol, so an AVX CPU without FMA still runs these kernels, which
is what makes the guard's baseline the real one.

Session lifecycle on the same run: a second finalize replays the stored result
instead of failing, append to a finished session returns 404 `session_not_found`,
finalize of an unknown id returns 404 `session_not_found`, and DELETE after
finalize returns 200. No request hung and no entry stayed stuck.
