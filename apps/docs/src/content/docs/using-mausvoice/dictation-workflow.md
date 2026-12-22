---
title: "The dictation workflow"
description: "Follow audio through recording, transcription, optional rewriting, history, and insertion."
sidebar:
  order: 2
---

A dictation crosses distinct stages, and most configuration and troubleshooting questions come down to which stage is involved.

1. **Trigger:** the global hold-to-dictate shortcut starts capture.
2. **Capture:** the selected microphone supplies audio while the shortcut remains held.
3. **Transcription:** either the local Whisper sidecar or an API provider converts audio into raw text.
4. **Dictionary handling:** replacement rules correct or expand recognized text. Glossary context can help recognition where the provider supports it.
5. **Filtering:** when enabled, the hallucination filter strips known silence-only phrases and drops text the model marks as silence when that part of the recording holds no speech energy.
6. **Spoken commands:** when enabled and the dictation language is English or Auto, formatting commands like "new line" and "scratch that" are executed.
7. **Symbol conversions:** "hashtag" and "pound sign" are converted to `#`.
8. **Post-processing:** when enabled, the active writing style is applied. An English dictation in a prose style that is at most two sentences, about thirty words, and under two hundred characters is styled on the device by deterministic transforms; longer dictations, dictations in another language or in Auto-detect, the structured styles (Email, Bullets, Notes), and custom styles go to the generative provider. With post-processing off, built-in styles still use the local transforms and everything else keeps the text from the previous stages.
9. **Persistence:** unless Incognito suppresses it, the app stores the transcription record and attempts to retain its audio snapshot. History targets 20 transcriptions, so each save deletes the oldest row past that target together with its audio snapshot, and protected rows count toward the 20. The cleanup deletes as many other rows as the total exceeds 20 by, so History returns to 20 whenever it holds that many rows it may delete. A failed transcription whose audio is waiting for a retry counts toward those 20 rows, and the cleanup protects the newest 10 of them in preference to the oldest successful rows, so a retry can outlast a newer successful row and still send the recording.
10. **Delivery:** mausVoice invokes the selected paste or simulated-typing strategy for the focused target. The paste strategy uses the clipboard; simulated typing sends keystrokes instead.

The target application's focus matters at delivery time. If you start in one field and click elsewhere while a network provider is still processing, the later focus can receive the text.

A cancellation is different from a provider failure. Pressing **Escape** uses the cancel-transcription shortcut, while errors should leave diagnostic evidence or a failed status. Avoid repeatedly triggering the hotkey during cleanup; first wait for the pill to return to idle.
