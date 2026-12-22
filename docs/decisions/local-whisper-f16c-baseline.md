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
a message that names the requirement instead of faulting mid-request.

The floor moves from Sandy Bridge and Bulldozer, January and October 2011, to Ivy
Bridge and Piledriver, April and October 2012. Every Mac that runs a supported
macOS release already has F16C.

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
