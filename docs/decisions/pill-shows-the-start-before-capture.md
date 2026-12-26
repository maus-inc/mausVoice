# The pill announces a dictation start, and the local model warms after capture

Date: 2026-12-21
Status: accepted
Relates to: [pill-idle-follows-the-stop-gate](pill-idle-follows-the-stop-gate.md),
[dictation-finalize-after-release](dictation-finalize-after-release.md),
[warm-microphone-policy](warm-microphone-policy.md)

## Context

A dictation start does real work before the microphone opens. The language
resolve, the style load, the app-target lookup (bounded at 1.5 s) and the audio
intake subscription all run in front of `start_recording`. None of them wrote a
phase, so the pill stayed idle for the whole window, and under the default
while-active visibility an idle pill is not on screen at all. A press being
prepared therefore looked exactly like a press that was ignored.

The local session made it worse. `LocalTranscriptionSession.onBeforeRecordingStart`
subscribed to `audio_chunk` and then awaited `warmModel`, and the caller runs
that hook before `start_recording`. A first-run local model download is up to
226 MB, so the microphone stayed shut for the whole download, the pill stayed
hidden, and every word the user spoke was lost. The hook's own comment claimed
the download happened "while chunks are already landing", which was false: no
chunks exist until `start_recording` is called.

A stop in that window made it look like a finished take. `stop_recording`
answers `EMPTY_RESULT` when no native session exists, so the stop built a take
from zero samples, finalized it, produced no transcript, and published idle from
the detached path. The user saw "Finalizing audio", then idle, and nothing else.

Finally, the phase reconciliation heartbeat only re-sent `idle`. A recording
whose `set_phase("recording")` failed twice left the pill idle for the whole
take, while the log said the recording was running.

## Decision

**The start writes a phase before any pre-capture work on the device.** Dictation
mode resolves its dictation language, then sends `loading` with the stage label
"Starting" before the style load, the app-target lookup, the audio-intake
subscription and `start_recording`. The `recording` phase replaces it when
`start_recording` returns and capture is open. Language resolution is the one
await in front of the announcement, because the mode it publishes depends on the
answer. Agent mode keeps its own presentation because it owns its surface.

**The recording phase waits for capture to open.** It is written after
`commitNativeStart`, not beside the start. The device-open window is the press
being prepared, and a pill that says "Recording" while the device is still
opening describes a recording that does not exist yet. The write still goes
through the phase bookkeeper, so an idle retry issued before it cannot land
after it.

**The take's own limits start when capture opens, and only while the start still
owns the recording.** The duration timers and the volume dim start after the
session hook returns and after the ownership recheck, not before either. The
hook now returns one status round trip after the subscription, so nothing slow
sits in front of the limits, and a start cancelled during the recording phase
write can no longer leave timers and the dim running over a teardown that
already cleared both.

**The local model warm runs after capture, never in front of it, and never
inside a callback the stop waits on.** `onBeforeRecordingStart` subscribes and
nothing else. `onRecordingStart` listens and reads the model status, which is
one IPC round trip, and attaches the pretranscriber when the model is present.
A missing model is downloaded detached from that callback, because the
activation gate defers a stop until the start callback returns, and a first-run
download awaited there kept the microphone open after the user let go. When the
download finishes, the attach re-checks the scope, the abort flag and the
finalize flag first, so a slow download cannot attach a pretranscriber to a take
nobody will read. The final transcript never waited on the download: the
request path asks the sidecar for the download job it already has running rather
than starting a second one.

**A stop with no live native recording cancels the start.** `captureStopForTake`
reads `hasLiveNativeRecording()` before it invokes the native stop. Until the
start reserves its generation there is no stop command to address, so there is
no take to finalize; the abort path owns the idle, and no empty transcription
runs. A stop that lands after the reservation but before `start_recording`
returns stays a take on purpose: the device may already be open, and
`stop_or_recover_scoped` seals what it captured. Cancelling there would throw
away real audio to avoid a short transcript.

**A superseded start does not clean its session up.** The start tail that runs
after `onRecordingStart` used to call `session.cleanup()` whenever the recording
was no longer current. With the model work moved into that hook, the window is
now as long as a model read, and a stop inside it hands the session to a take whose
finalize is still transcribing. `cleanup()` aborts that take's request scope, so
the transcript came back discarded. Every path that invalidates a start already
owns the teardown: an abort cleans the session itself, and a stop leaves it to
the take's `finally`.

**The heartbeat re-sends the newest issued phase, not only idle.** The
bookkeeper records the phase on issue, on acknowledgement and on failure, so a
dropped write is visible. The heartbeat re-asserts it while a recording owns the
pill, and idle still goes through the stop gate. Pause and resume now write
through `sendPhaseToPill` so the bookkeeper sees every phase the pill is told.

## Consequences

The pill is non-idle from the end of language resolution to the end of the take,
so a press always has a visible answer, and "Starting" is distinct from
"Recording" and from "Finalizing audio". A start superseded during language
resolution publishes nothing, because no take of its own was ever admitted.

"Starting" now covers the whole device open, which on a cold WASAPI device can
be over a second, and "Recording" appears only once `start_recording` has
returned. The acknowledgement the press needs is the loading phase, which is
already on screen from before the style load, so nothing is delayed by waiting
for the open before painting the recording.

On the non-live path the duration limit and the volume dim start after the
recording-phase write and after `onRecordingStart` returns, each behind its own
ownership check, so a start superseded during either await starts neither effect.
A first-run model download no longer delays them either, because the download
runs detached from the hook rather than inside it.

The live-streaming path starts both effects as soon as it dispatches the provider
handshake, without waiting for the hook or for the handshake to finish, because a
provider that is slow to answer must not leave the microphone open without a
limit or a dimmed volume.

A detached take still lets the pill go idle while its transcript is produced.
That is the split [dictation-finalize-after-release](dictation-finalize-after-release.md)
chose, and a queue indicator on the idle pill is separate work.

A stop during the local warm is a real take. The native stop returns the audio
it captured, so the transcript is produced from the whole recording even though
the pretranscriber was never attached.

The local session no longer blocks the microphone on a model download, so a
first-run dictation captures audio while the model arrives. Its transcript can
still exceed the 90 s finalize bound on a slow connection, in which case the
recording is preserved with a warning instead of lost.

A stop that lands before the recorder admitted the take still shows "Finalizing
audio" for the abort that cancels the start, because the stop labels the pill
before its gate decides whether there is a take. The window is one abort round
trip and the label is cleared by the idle the abort publishes, so the pill goes
from "Starting" to hidden with no transcript attempted. Moving the label behind
the liveness check was rejected: the worker-detected stop reaches the same code
with a real take, and the label has to be on screen before the stop IPC, not
after it.
