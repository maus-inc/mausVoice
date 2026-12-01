# Voice activation: architecture and engine decision

Date: 2026-11-29
Status: foundation implemented, engine adapter pending
Issue: #415

## Intent

A user configures a start phrase and a separate stop phrase. While idle, the app
recognises the start phrase locally, begins dictation, drops the phrase itself
from the recording, recognises the stop phrase during dictation, ends the
session, and finalises the transcription. Nothing in the wake or stop path may
send audio to a cloud service.

## Engine analysis

The three candidates in the issue were checked against primary sources.

| Candidate | Supports arbitrary runtime phrases | Runs offline | Native desktop fit | Verdict |
| --- | --- | --- | --- | --- |
| sherpa-onnx keyword spotting | Yes, open vocabulary | Yes | Rust crate already in the tree | Preferred, blocked on tokenisation |
| Picovoice Porcupine | Custom phrases are trained per platform in the cloud | No, needs an AccessKey validated online | Native SDK, but a cloud account is required | Rejected |
| openWakeWord | No, custom words need model training | Yes | Python runtime, no runtime phrase input | Rejected |

Sources:

- sherpa-onnx open-vocabulary KWS, including the keywords file format and the
  per-keyword boost and threshold:
  https://k2-fsa.github.io/sherpa/onnx/kws/index.html
- Porcupine AccessKey requirement and cloud training of `.ppn` models:
  https://picovoice.ai/docs/porcupine/
- openWakeWord README, which documents training custom models and a Python
  runtime: https://github.com/dscripka/openWakeWord

## The blocker

sherpa-onnx keyword spotting does not accept raw phrases. Each keyword line is a
sequence of BPE tokens produced by `sherpa-onnx-cli text2token` against the
model's `bpe.model`. The patched `sherpa-onnx-sys` crate in this repository
exposes the spotter, stream, decode, and result calls, but it exposes no
`text2token` call. Verified in
`patches/sherpa-onnx-sys-1.13.5/src/kws.rs`.

The app therefore has to tokenise a user-typed phrase at configuration time. The
vendored cargo tree in this repository contains only the crates already in the
lockfiles, so a new tokeniser crate cannot be added and compiled in the offline
sandbox. Two options remain:

1. Implement the model's BPE tokeniser in the sidecar, including the
   sentencepiece model parse, and keep it versioned with the KWS model.
2. Use sherpa-onnx's streaming recogniser (already exposed by the existing
   `sherpa-onnx` dependency) and match the normalised phrase text, which needs no
   tokeniser but costs more CPU than a dedicated spotter.

This is an engine-selection decision with a real CPU and maintenance trade-off,
so it belongs to the maintainer rather than being guessed here.

## Architecture implemented in this change

The parts that do not depend on the engine choice are complete and unit-tested.

- `apps/desktop/src-tauri/src/voice_activation/state.rs` is the lifecycle
  machine: disabled, initialising, armed, wake detected, starting, dictating,
  stop detected, finalising, unavailable, recovering. It owns cooldowns,
  duplicate suppression, low-confidence rejection, and the rule that a stop can
  only fire while dictating.
- `ring.rs` is a bounded rolling window on an absolute sample timeline. It
  recovers the speech spoken while the detector was still processing the phrase.
- `boundary.rs` converts a detected phrase span into the exact audio range that
  may reach transcription, with a silence guard and clamping to the recording.
- `phrase.rs` normalises and validates phrases and maps the three user-facing
  sensitivity levels onto coherent engine thresholds.
- `platform/audio.rs` gains a native tap. The capture callback hands each block
  to a bounded queue on the audio thread. No idle audio passes through React or
  Tauri events, which is the privacy and overhead requirement in the issue.
- Migration 101 and the preference row add the opt-in configuration, with voice
  activation off by default.

## Data flow once the adapter lands

```
capture callback (audio thread)
  -> bounded channel (drop and count on overflow)
  -> recognition worker (owns the model, never the UI thread)
  -> detector result with absolute phrase start and end
  -> VoiceActivationMachine
  -> start or stop dictation with keep_from_sample or keep_to_sample
  -> recording buffer trimmed by boundary.rs before transcription
```

The recording buffer and the detector share one absolute sample timeline, so the
boundary is arithmetic rather than an estimate.

## Privacy

- The engine runs in this process or in the local transcription sidecar. No
  audio leaves the machine for wake or stop detection.
- Voice activation is off by default. The settings copy states that the
  microphone stays active while it is armed.
- Retained samples are optional and deletable.

## Remaining work

1. Choose the tokeniser path or the streaming-recogniser path.
2. Implement the sidecar adapter and its model packaging and download.
3. Add the Tauri commands, regenerate `bindings.ts`, and wire the worker to the
   existing dictation start and stop paths.
4. Build the settings section, the pill and tray feedback, and the sample
   recording flow with the minimum of three samples per phrase.
5. Validate on real hardware: false accept and false reject rates per
   sensitivity, background noise, accents, latency, and CPU while armed.
6. Add the cross-platform packaging checks. Linux local checks do not prove the
   Windows or macOS paths.

## Acceptance criteria mapping

| Criterion | State |
| --- | --- |
| Custom start and stop phrases | Validation and persistence done, detection blocked on the engine decision |
| Local-only recognition | Architecture is local by construction, engine adapter pending |
| No phrase in the transcript | Boundary math and tests done, wiring pending |
| Preserve speech after the start phrase | Ring and boundary done, wiring pending |
| Stop ends and finalises | State machine done, wiring pending |
| Three sensitivity levels | Mapping done, UI pending |
| Retained samples and deletion | Preference and descriptor parsing done, recording pending |
| Visual and audible feedback | Preferences done, UI pending |
| Off by default with disclosure | Done |
| Disabled means no recognition | Done by construction, adapter pending |

## 2026-11-29: local VAD-gated ASR matcher

The engine decision is settled. The high-level `sherpa-onnx 1.13.5` crate
exposes `KeywordSpotter` but no tokeniser binding, and the prebuilt static
library lacks the `SherpaOnnxText2Token` symbol, so typed-phrase keyword
spotting is not reachable through the crate. The shipped SenseVoice model is
already reachable through the sidecar's `/v1/transcriptions` endpoint, so the
matcher reuses it.

The pipeline is:

1. `platform::WarmCapture` taps the warm input stream without opening a second
   device.
2. The worker resamples to 16 kHz and a VAD segmenter (`voice_activation::vad`)
   closes a segment on sustained silence or at the 3 s cap.
3. The segment is transcribed by the local sidecar (`client::HttpTranscriber`).
4. `normalize_phrase` and the phrase match run locally.
5. A start match emits `voice-activation://event` with `kind: "start"`; the
   renderer starts the normal dictation path. A stop match emits `kind: "stop"`;
   the renderer stops and finalises.
6. `trimVoiceActivationPhrases` removes a leading start phrase and a trailing
   stop phrase from the final transcript.

This keeps the entire wake and stop pipeline on the device. No cloud call is
added.

Remaining work after this change:

- Regenerate `bindings.ts` when a build with the sidecar toolchain is available.
- Validate on real hardware: false accept and false reject rates, latency, CPU
  while armed, and the Windows and macOS paths.
- Wire the visual and audible feedback preferences to the activation cue. The
  normal recording chimes still play.
- Add the sample recording flow with at least three samples per phrase.

Updated acceptance mapping:

| Criterion | State |
| --- | --- |
| Custom start and stop phrases | Validation, persistence, settings UI, and matching done |
| Local-only recognition | Done. Warm tap, VAD, sidecar ASR, local match |
| No phrase in the transcript | Done in `transcribe.actions.ts` |
| Preserve speech after the start phrase | Done. The warm stream is live and the VAD pre-roll keeps the first syllable |
| Stop ends and finalises | Done. Worker emits `stop`; the renderer stops the normal path |
| Three sensitivity levels | Done. Profile maps energy, pre-roll, and silence windows |
| Retained samples and deletion | Persistence done, recording flow pending |
| Visual and audible feedback | Preferences and UI done, cue wiring pending |
| Off by default with disclosure | Done |
| Disabled means no recognition | Done. The tap is removed on stop |

## 2026-12-01: settings polish after a first-use review

The settings surface was revised because the first version felt like a prototype.

- Default phrases. The card falls back to "Hey Maus" and "Stop listening" when
  no phrase is stored, and enabling persists them. Before, the enable switch was
  disabled on first run with empty fields and no explanation, so the feature
  could not be turned on without guessing.
- One test path. The separate "record sample" buttons and the "at least three
  samples per phrase" requirement are gone. Each phrase has one Test action.
  When "Keep recordings" is on the test clip is saved for replay; when off it is
  transient. The matcher never trained on samples, so a required count was
  friction with no effect.
- Live state. The card heading shows a status chip (Listening, Dictating,
  Unavailable, and the transitional states). An enable failure and a stopped
  worker surface a warning instead of silently flipping the switch back.
- Copy. "Flash the pill" was inaccurate, the cue reveals the pill. The
  sensitivity copy now says it can trigger on background noise. The docs were
  aligned with the real labels and the real phrase limit of two to 64
  characters.

## 2026-12-01: Audio boundary and disable behaviour

CodeAnt found three gaps in the voice activation path. Two are fixed here.

- The warm seed is trimmed before the chunk callback receives it. The
  previous code drained the seed from the recording buffer after
  `start_recording` had queued it, so a streaming consumer could receive
  the start phrase even though the sealed recording excluded it.
  `StreamSink::start_recording_trimmed` applies the wake boundary first and
  stores the kept origin. `a_warm_transition_trims_the_seed_before_the_chunk_callback`
  pins the order.
- Disabling the feature while a take is running now emits a stop event.
  `voice_activation_stop` checks the machine state before it detaches the
  worker. Without this, the recorder kept running with no worker left to
  detect the stop phrase. The renderer already handles the event, so no
  renderer change was needed.

Still open. Audio spoken after the start phrase and before the recorder
starts is only retained by the warm pre-roll, which defaults to 0.5s. A
slow sidecar transcription can outlast it. The correct fix is to hand the
worker's detected segment to the recorder as a seed. Widening the shared
pre-roll would prepend more audio to every manual press, so it is not the
fix. That change needs a protocol field, a recorder seed override, and a
test that drives a same-breath phrase through the worker.

Also still open. Live chunks captured after the stop phrase are forwarded
to a streaming consumer before the seal applies the boundary. The final
transcript is trimmed in TypeScript, so the text is correct, but the audio
consumer can see the phrase. Buffering chunks until the stop boundary
would add latency to every streaming take and needs a separate design.
