# Voice activation: architecture and engine decision

Date: 2026-11-29
Status: implemented, hardware validation pending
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
- `boundary.rs` keeps the bounded window on an absolute sample timeline and
  converts a detected phrase span into the exact audio range that
  may reach transcription, with a silence guard and clamping to the recording.
- `phrase.rs` normalises and validates phrases and maps the three user-facing
  sensitivity levels onto coherent engine thresholds.
- `platform/audio.rs` gains a native tap. The capture callback hands each block
  to a bounded queue on the audio thread. No idle audio passes through React or
  Tauri events, which is the privacy and overhead requirement in the issue.
- Migration `102_voice_activation.sql` and the preference row add the opt-in
  configuration, with voice activation off by default.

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

CodeAnt found four gaps in the voice activation path. Two are fixed here.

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

## 2026-12-01: same-breath handoff, cloud trimming, and the open tradeoffs

The open items from the previous entry are resolved or recorded.

### Same-breath audio (#430)

The worker now hands the audio it captured after the wake phrase to the
recorder, so a phrase spoken in one breath with the dictation keeps the words
that follow it.

- `Recorder::set_wake_seed` stores the samples and their capture-timeline
  origin. `Recorder::clear_wake_seed` drops them when a take ends without a
  voice start.
- `wake_seed_samples` in `worker.rs` slices the detected segment from
  `phrase_end` and stores it before `WakeDetected` is published, so the seed is
  in place before the renderer calls `start_with_trim`.
- `StreamSink::start_recording_trimmed` takes a seed override.
  `adopt_warm_stream` takes the seed only after it accepts the warm stream, so
  a rejected stream leaves the seed for the cold path instead of consuming it.
- The worker slices the seed at the phrase boundary, so the recorder does not
  trim the start phrase again.

A cold start now carries the seed too. `try_start_on_device` takes it through
`take_wake_seed_for`, which matches the rate the device opened at. A seed from
another rate is dropped, because its samples and its boundary address the old
device's timeline. A warm stream rejected for a different preferred device
clears the seed, because it belongs to the device the press is leaving.

### Cloud and batch activation origin (#431)

`activationOrigin` now reaches every transcription path.

- `BatchTranscriptionSession` takes the flag and passes it to the pause
  pretranscriber and to the whole-recording request.
- The final transcript is trimmed once at delivery in `DictationSideEffects`,
  using `trimVoiceActivationTranscript`. That covers cloud live-streaming
  sessions, which never call `transcribeAudio`. The trim is idempotent, so the
  local and batch paths that already trimmed keep the same text.

### Stop phrase in live chunks

Kept as is, and the decision is final. The detector closes a VAD segment about
0.25 s after a pause (Balanced `min_silence_duration`), so the stop phrase is
recognised on the natural pause that follows it, before the next batch.
Withholding chunks until the stop boundary is known would add that latency to
every streaming take for a case the pause already covers. The final transcript
is trimmed, so the phrase never reaches the delivered text; only interim text
can show it.

### Audio-thread tap

Kept as is, and the decision is final. The tap mutex is uncontended in normal
operation, the `Arc` clone is an atomic increment, and the per-block `Vec` is
what moves ownership to the worker. A lock-free slot needs a dependency or
unsafe code, and a preallocated ring is a larger change for no measured gain.

### Retained sample storage

An earlier review said the recordings are base64 in the preferences store. That
is not the current shape. `voice_activation_record_sample` writes a WAV file to
the app data directory and the preferences store holds only a descriptor with
`id`, `kind`, `durationMs`, `createdAt`, and the phrase it was recorded for.

- Cap. `MAX_VOICE_ACTIVATION_SAMPLES` is 10. `capVoiceActivationSamples` keeps
  the newest clips and reports the overflow, and `recordVoiceActivationSample`
  deletes the overflow files after the preference write succeeds.
- Encryption. Sample WAVs are not encrypted at rest. They live in the per-user
  app data directory next to the existing transcription audio, which is also
  unencrypted, and playback reads the file back through a command. Encrypting
  only this audio would need a key store and a decrypt path without changing
  the threat model of the other recordings. The decision is to keep the files
  unencrypted and bound their number and size.
- Debounce. Each sample is a user action that writes one descriptor, so a
  debounce would delay a one-off save with no benefit. The preference write is
  not on a hot path.

## 2026-12-03: cold start seed and cancellable disable

Two review warnings on #422 are fixed at the root instead of recorded as
trade-offs.

- The cold path uses the wake seed. `adopt_warm_stream` used to take the seed
  before it knew the warm stream was usable, so a missing, unusable, or
  mismatched stream dropped the audio captured after the wake phrase. It now
  takes the seed only after it accepts the stream, and `try_start_on_device`
  takes it through `take_wake_seed_for` when the cold device opens at the same
  rate. The seed carries its capture rate from `Recorder::set_wake_seed`, and a
  seed from another rate is dropped because its samples and boundary address
  the old device's timeline. `a_wake_seed_is_only_taken_at_its_own_rate` pins
  the match and the drop.
- Disabling voice activation cancels the request in flight. The worker used a
  blocking `reqwest` client with a 30 second timeout and a detached join, so a
  hung append or finalize kept the worker thread alive for up to the timeout.
  `VoiceActivationClient` now owns a current-thread Tokio runtime and an async
  `reqwest::Client`, and every request selects against a `watch` channel that
  `WorkerHandle::stop` signals. Dropping the request future closes the
  connection, so the thread exits at once. The stream create moved onto the
  worker thread so the client never starts a runtime inside the Tauri runtime.
  The session delete runs uncancellable with a 2 second budget, because a
  stopped worker still has to tell the sidecar to free the session, and the
  registry sweeper is the fallback. `stop_cancels_an_in_flight_request` proves
  the cancel returns in under a second.

## 2026-11-29 sample and settings polish

- Each retained clip stores the phrase it was recorded for. The settings list
  shows that phrase and the recording time, and marks a clip recorded for a
  different phrase, so a stale clip is visible instead of silently replayed.
  Clips saved before this field existed carry no phrase and are treated as
  current.
- Delete all asks for confirmation, and playback stops when the pane unmounts.
- The enable switch explains why it is disabled while a phrase is missing, the
  phrase fields cap input at the shared limit, and a reset action restores both
  defaults in one preference write.
- Concurrent starts coalesce, so two callers cannot each acquire a sidecar lease
  and leak one.

## 2026-11-29 recording-based phrase confirmation

- The recording flow does not train the model. The phrase text stays the source
  of truth, and the recordings confirm that the local transcription model hears
  the phrase in the user's voice. Three recognised samples mark the phrase as
  confirmed; unrecognised samples are kept but do not count.
- Each sample stores `detected` and `transcript`, so the settings can show what
  the model heard and mark an unrecognised clip.
- A replacement is recorded against the current phrase, so replacing a stale
  clip clears its stale marker.

## 2026-11-29 record-only phrase configuration

- A phrase can now be configured by voice. The user records three samples, the
  phrase is derived from the most common transcript, and the user can edit it
  before saving. This is separate from typing and does not train the model.
- Recorded clips are re-tagged to the derived phrase so they are not marked
  stale.

## 2026-11-29: Silero VAD and SenseVoice with token timestamps

This supersedes the energy VAD and proportional phrase boundary in the
2026-11-29 VAD-gated matcher section above. That pipeline worked, but three
choices were weaker than they should be. The desktop energy VAD was a hand-tuned
RMS gate. The phrase boundary was a character fraction over the segment. The
trigger confidence was hardcoded to 1.0.

The shipped pipeline is:

1. The local transcription sidecar owns a Silero voice activity detector
   (`sherpa-onnx::VoiceActivityDetector`) and a SenseVoice recogniser. The app
   sends 16 kHz mono audio to a streaming session.
2. Silero closes a speech segment. SenseVoice transcribes it and returns
   per-token start times and durations through
   `onnx_inference::transcribe_timed`.
3. The app maps the 16 kHz segment and token indices back to the capture
   timeline through the chunk map in `voice_activation::worker`, then places the
   phrase start or end on the matched token's timestamp.
4. The capture-rate detection ring keeps twelve seconds of audio, so the
   same-breath speech after the start phrase is seeded from the real capture
   timeline rather than a sidecar buffer.
5. Sensitivity maps to the Silero threshold, minimum silence, and minimum speech
   in the sidecar. The app keeps the cooldowns and the silence guard. The
   `boost`, `threshold`, and `min_confidence` fields are gone because no code
   ever consumed them honestly.

Engine choices and why:

- Silero VAD over an energy gate. Silero is a small MIT model trained for speech
  versus noise, and it is the detector the sherpa-onnx stack already ships. The
  pinned artifact is `silero_vad.onnx`, 643854 bytes, sha256
  `9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6`, the same
  digest as the official `k2-fsa/sherpa-onnx` `asr-models` release asset.
- SenseVoice over Whisper tiny, base, or small. SenseVoice is about 226 MB,
  multilingual, and roughly five times faster than Whisper small. It reports CTC
  token timestamps, which the phrase boundary needs. Whisper's `noSpeechProb`
  guard is useful, but Silero already gates speech, and Whisper's token timing is
  not exposed by the current `whisper-rs` path without extra work.
- sherpa-onnx keyword spotting is still rejected. The high-level Rust crate has
  no `text2token` binding, and the prebuilt static library lacks the symbol.
  Implementing the BPE tokeniser would add a model-coupled parser to maintain.
- Porcupine is still rejected because custom phrases are trained in the cloud and
  need an AccessKey. openWakeWord is still rejected because custom words need
  model training and the runtime is Python.

Verification in this change:

- `phrase_span_tokens` tests cover word tokens, subword pieces, and a phrase
  that appears inside a longer word.
- `DetectionRing` tests cover cross-block slices, eviction, and partial eviction
  that must keep the absolute offset.
- `map_device` tests cover a sample inside a chunk, the end of the last chunk,
  multiple chunks, an empty map, and pruning.
- The sidecar `Sensitivity` tests cover the ordering and the kebab-case wire
  format. The `sha256_hex` test pins the digest helper.
- `cargo check` passes for `packages/rust_transcription`.
- Hardware validation is still pending: false accept and false reject rates,
  latency, CPU while armed, accented English, and the Windows and macOS paths.

## 2026-12-10: adversarial review of the wake and stop path

A research pass against primary sources found three quality risks in the
detection path. One is fixed here; two stay as documented trade-offs.

### Fixed: linear resampling aliased the recogniser input

The worker resampled the capture stream to 16 kHz with linear interpolation and
no anti-aliasing filter. On any device that is not already 16 kHz (48 kHz is the
common Linux and Windows default) decimation folds everything above 8 kHz back
into the speech band. That corrupts the fricatives (s, f, th) phrase matching
depends on and can make the voice activity detector miss speech. Sources: the
aliasing explanation at https://carelesswhisper.app/blog/resampling-48-to-16-khz
and the linear-interpolation defect report at
https://github.com/peteonrails/voxtype/issues/641, which names this exact
48 kHz to 16 kHz case as a transcription-quality defect.

`voice_activation::resample::resample_band_limited` now applies a windowed-sinc
low-pass (the same kernel as `packages/rust_transcription/src/audio.rs`) before
interpolating. Tests prove a 14 kHz tone that linear interpolation folds to
full-amplitude 2 kHz is attenuated below 0.1 RMS, a 1 kHz passband tone survives
above 0.6 RMS, and DC is preserved. The worker, the phrase-test clip path, and
the cold wake-seed path all use it.

### The streaming and batch paths apply the same near-silence gate

The batch transcription endpoint applies a near-silence energy gate
(`hallucination_filter_enabled` then `is_near_silent`). The streaming detection
endpoint used to rely on Silero VAD alone, which left an asymmetry: a quiet
segment the detector still emitted went straight to the recogniser. The
streaming request now carries the same `hallucination_filter_enabled` flag (the
desktop sends `true`), and `VoiceActivationSession` skips a closed VAD segment
that `is_near_silent` reports as too quiet before transcribing it. Both paths
now reject a quiet room the same way, with Silero VAD still the first gate. A
phantom-phrase filter is not added because it is language specific, and the
exact-phrase match already rejects unrelated text. See
https://dev.to/ji_ai/whisper-hallucinates-on-silence-187-phantom-transcripts-in-a-week-4pdh
for why a second gate after VAD removes more than VAD alone.

### Limitation: the trim precision depends on the model's timestamps

The wake and stop boundaries are trimmed from token timestamps. SenseVoice
reports CTC token timestamps, which are good. Parakeet and Canary report no
timestamps, so `phrase_span_fraction` places the boundary from the segment
duration instead. Even with timestamps, word boundaries are approximate
(https://whipscribe.com/blog/word-level-timestamps-whisper-2026). The silence
guard in `boundary.rs` absorbs the slack, so a trim clips a syllable at the edge
rather than leaking the phrase. Hardware validation should measure how often the
first or last dictated syllable is clipped on each model.
