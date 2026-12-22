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

**The start writes a phase before any pre-capture work.** Dictation mode sends
`loading` with the stage label "Starting" as soon as the start is admitted, and
the existing `recording` write replaces it when `start_recording` is dispatched.
Agent mode keeps its own presentation because it owns its surface.

**The local model warm runs after capture, never in front of it.**
`onBeforeRecordingStart` subscribes and nothing else. `onRecordingStart` listens,
warms, and bails if the recording ended while the warm ran, so a slow download
cannot attach a pretranscriber to a take that already cleaned up. A stop during
the download is covered by the stop path's own readiness check, which joins the
same download.

**A stop with no live native recording cancels the start.** `captureStopForTake`
reads `hasLiveNativeRecording()` before it invokes the native stop. Nothing was
captured in that window, so there is no take to finalize; the abort path owns the
idle, and no empty transcription runs.

**A superseded start does not clean its session up.** The start tail that runs
after `onRecordingStart` used to call `session.cleanup()` whenever the recording
was no longer current. With the warm moved into that hook, the window is now as
long as a model download, and a stop inside it hands the session to a take whose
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

The pill is non-idle from the moment a start is admitted, so a press always has
a visible answer, and "Starting" is distinct from "Recording" and from
"Finalizing audio".

The `recording` phase is still written in parallel with `start_recording`, not
after it, so a cold device that takes seconds to open shows recording before the
first sample can flow. That is deliberate: waiting for the open before painting
would delay the acknowledgement the press needs, and
[warm-microphone-policy](warm-microphone-policy.md) already treats the open as
the dominant cost. The alternative is on the table if the first-sample delay is
ever made visible some other way.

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
