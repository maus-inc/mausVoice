# A failed provider handshake keeps the recording and reports it on the pill

Date: 2026-12-21
Status: accepted

## Context

A live streaming provider that failed to connect used to end the dictation.
`startLiveProviderRecording` logged the failure, cleaned up the session, and
called `stopRecording()`. The microphone capture, which had already recorded
whatever the user said, was thrown away with it.

Issue #492 makes recording continuity the central requirement: the microphone
is the user's capture, and the provider is one way to transcribe it. The issue
also requires the pill to report what happened instead of dropping to idle, and
it forbids reusing the loading stage text for terminal outcomes or building a
second retry architecture beside #457.

## Decision

A failed live-provider start marks the take and leaves the microphone running.
`startLiveProviderRecording` no longer receives `stopRecording`. It calls
`onLiveProviderUnavailable`, which sets a per-recording flag, stops forwarding
audio to the dead session, and tells the pill the connection is unavailable.
The stop path then skips `finalize`, which could hang on a socket that never
opened, and hands the complete waveform to the existing failed-transcription
recovery, so `preserveAudioOnFailure`, Incognito, and the History retry flow
apply unchanged.

Terminal outcomes get their own pill message, `InMessage::Outcome`, rather than
a repurposed `StageText`. It carries text, a tone, a duration and a sequence
number. The pill clamps the duration into a 1.2 s to 5 s window, draws it
buttonless, leaves the phase untouched, and drops an outcome whose sequence is
older than the last one applied. The desktop numbers outcomes across recordings
and sends them through the existing pill banner queue so an outcome cannot race
a toast.

## Consequences

A provider outage now costs a retry from History instead of the recording.

The pill's phase vocabulary stays small: Idle, Recording, Loading and Paused are
unchanged, and an outcome shows beside them.

Success and Info outcomes share the normal banner style; only Error paints red.
The words carry that difference, and a future pill can style success separately
without changing the wire format.

The GTK, macOS and Windows crates cannot be compiled in a Linux sandbox without
GTK development libraries and the offline registry entries for `objc` and
`windows-numerics`, so the shared crate is tested here and the three handlers
are compiled by their platform CI jobs.
