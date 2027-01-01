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
- Migration `104_voice_activation.sql` and the preference row add the opt-in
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

## Consequences

- Wake and stop detection run on this machine, in the worker process or the
  local transcription sidecar. No idle audio leaves the device.
- The feature is off until the user turns it on, and the settings copy states
  that the microphone stays active while it is armed.
- The matcher depends on the shipped SenseVoice model, so a missing model
  blocks detection and the settings surface reports it.
- Retained samples are optional, deletable, and stored only on this device.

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

Two limits were open at this point and are settled further down. Audio spoken
between the start phrase and the recorder start is now seeded from the worker's
detected segment, in the same-breath section below. Live chunks captured after
the stop phrase stay forwarded, in the stop-phrase-in-live-chunks section below.

## 2026-12-01: same-breath handoff and cloud trimming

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

`activationOrigin` reaches the local transcription session, which trims the
wake and stop phrases from its own transcript.

- `LocalTranscriptionSession` takes the flag and uses it when it builds the raw
  transcript.
- Cloud and batch sessions do not receive the flag. The final transcript is
  trimmed once at delivery in `DictationSideEffects`, using
  `trimVoiceActivationTranscript`. That covers cloud live-streaming sessions,
  which never call `transcribeAudio`. The trim is idempotent, so the local path
  that already trimmed keeps the same text.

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

Two defects in the first cut are fixed at the root rather than recorded as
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

Hardware validation remains outstanding. False accept and false reject rates,
latency, CPU while armed, accented English, and the Windows and macOS paths are
not measured yet, and no measurement substitutes for them.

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

## 2026-12-11: the worker handles live in the store

The sidecar lease, the live sidecar URL, the restart queue and the start in
flight moved out of module variables in `voice-activation.actions.ts` and into a
`voiceActivationRuntime` slice of the app store. Three reasons drove it.

- One owner. A second caller could overwrite the lease slot and leak the first
  lease. One reader and one writer per handle removes that class.
- Findable state. The app keeps its state in one place. A private copy in the
  actions file is invisible to a debugger and to tests, which had to mock the
  module and hand-build promises.
- No second copy. A shortcut in one file gets copied into the next.

The slice is not persisted. Every field starts `null`, so `INITIAL_APP_STATE`
stays a plain snapshot that `structuredClone` can copy; the non-null values are
live handles, so do not deep-clone the state while an operation is active.

## 2026-11-29: bounded retirement and a bounded sidecar session count

Two review rounds found the same class twice, so both are recorded together.

### Retirement is bounded

`WorkerHandle::retire` joined the worker thread with no deadline. A thread
wedged inside a device call (a capture open that never returns) blocked the
wipe and the restart that called it for as long as the call hung, and the
service held its lock while waiting. `join_within` now moves the join to a
watcher thread and gives the caller `RETIRE_GRACE` (5 s). A join that misses
the grace marks the handle abandoned, and an abandoned worker suppresses its
own `publish`, so a replaced worker can never emit a start or a stop for a take
the service already handed to its successor. The thread is left to finish; it
holds no lock the caller needs.

### The sidecar caps live sessions

`POST /voice_activation/sessions` created a detector per request with no limit.
A burst of creates (a restart loop, a renderer retry) allocated unbounded
detectors, each holding a recogniser and an ONNX arena. `VoiceActivationRegistry`
now tracks a `live` count of committed sessions plus reservations and caps that at
`MAX_SESSIONS` (8). A create that cannot reserve answers 503 with
`voice_activation_capacity` before it touches the model, so the failure costs
nothing and the caller can tell a full sidecar from a broken one. The
reservation is released when the create fails, and the slot is counted as live
once the session is inserted; delete and the staleness sweep both decrement, so
a create that is never followed by a delete cannot leak a slot.

A reset (delete then create) stays inside the cap because the delete frees the
slot before the create reserves it.

## 2026-11-29: one mailbox per instruction kind, and a stream that stops delivering

A review round on the capture worker found two ways a non-blocking send lost
work, and a third finding on the health signal it relies on.

### Each instruction kind keeps its own mailbox

`ThreadBoundWorker` kept a single latest-wins mailbox for anything that could not
enter the full channel. A health query and a `release_hold` shared it, so the
query replaced the release and the worker answered the query with the microphone
still held. A wake-seed clear and a pending release shared it the same way, so a
stop or decline could drop the release. `PolicySlots` now holds one slot per
`PolicyKind` (`Release`, `Linger`, `Seed`) and queries have their own mailbox, so
no instruction can displace another kind and each kind still keeps only its most
recent instruction.

Ordering across the two paths matters as much as the split. A task in the
channel was queued before anything that had to be stashed, so the worker drains
the channel first and only then the slots. Without that order a stashed query
answered before a stop that was already queued, and a stashed wake seed could be
applied after the take that needed it.

### The activation paths no longer block on a wedged capture worker

`set_wake_seed`, `clear_wake_seed` and `release_hold` were blocking sends. The
activation worker calls them from its own thread, so a capture worker wedged
inside a device call held that thread and the local-data wipe behind it. All
three now use the non-blocking per-kind path, and the ordering argument above
keeps the seed ahead of the take that follows it.

### An open stream that stopped delivering is not idle

`CaptureHealth::Live` meant only that no fault was reported. A stream the host
never faults but that stops delivering audio stayed `Live` forever, so the armed
worker kept waiting on a stream that would never hand it another block, and
voice start stayed unavailable. `CaptureHealth::Stalled` covers a stream that
delivered and then went silent past `STALE_WARM_SILENCE`, and the worker reports
the microphone as unavailable instead of treating it as a quiet room. A paused
stream still reads `Live` because the pause is deliberate.

### The stop phrase is cleared from the ring that is handed over

`stop_with_handoff` moved `preroll_after_stop` out of the recording before the
seal ran, so the seal read an empty field and the stop phrase stayed in the ring
the warm stream keeps. The next take prepended it to its transcript. The handoff
now clones the handle, and a test asserts the ring the warm stream keeps is
empty after the handoff.

The clear runs inside `seal_capture_audio`, after `stop_recording` has already
switched the sink to `SinkMode::Warm`, so the callback can append post-stop audio
before the clear and that audio goes with the phrase. Removing only the retired
take's tail needs the ring's origin on the stream timeline, which the ring does
not carry. The trade stands as written: a few blocks of lost pre-roll for the
next take against a stop phrase that leaks into its transcript. A ring-origin
change can narrow it later without touching this ordering.

## 2026-12-29: a rejected cancel keeps the transfer running

Disabling voice activation while the model downloads cancels the transfer. When
the sidecar rejects the cancel, `cancelVoiceActivationModelDownload` used to
record `modelPhase: "failed"`, the phase a download failure uses. The card then
replaced the progress bar and the Cancel button with a Retry alert, so the user
lost the progress and the ability to retry the cancel while the transfer kept
writing to disk.

The phase is now `cancel-failed`. `TRANSFER_RUNNING_PHASES` in
`apps/desktop/src/state/voice-activation.state.ts` includes it, so the progress
bar and the Cancel button stay mounted, the warning says the cancel failed and
the transfer is still running, and `useVoiceActivationModelMissing` stays
suppressed. The next ordinary progress event returns the phase to `downloading`,
and a completed event advances it to `verifying`. The card derives which of the
two to show from the retained snapshot, so a transfer whose bytes already
arrived keeps reading as verification.
`clearVoiceActivationModelOutcome` leaves the phase alone on purpose, because
clearing it would hide a running transfer.

`cancelVoiceActivationModelDownload` and `setVoiceActivationEnabled(false)`
report the same phase, and
`apps/desktop/src/actions/voice-activation.actions.test.ts` asserts it on both
paths.
