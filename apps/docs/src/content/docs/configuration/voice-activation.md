---
title: "Voice activation"
description: "Start and stop dictation with your voice using an offline start and stop phrase."
sidebar:
  order: 12
---

Voice activation lets you start dictation by speaking a start phrase and stop it by speaking a stop phrase. Both phrases are recognised on this computer. No audio leaves the machine.

The feature is off by default. Turn it on in **Settings → Dictation → Voice activation**.

## Before you enable it

- The microphone stays active while voice activation is armed. The app shows a pill or tray indicator so you can see when it is listening.
- Recognition runs through the bundled local transcription sidecar. It does not use an API provider.
- The phrases are personal. Choose phrases you do not say in normal speech.

## Set the phrases

1. Open **Settings → Dictation → Voice activation**.
2. Turn on **Enable voice activation**.
3. Enter a **start phrase** and a **stop phrase**.
4. Choose a **sensitivity** level.

A phrase needs two to five words and at least one letter. The start and stop phrases must differ.

## How recognition works

While voice activation is armed, the app keeps a warm microphone stream and runs a voice activity detector on it. When speech ends, the segment is transcribed by the local sidecar and compared with your phrases. A start match begins the normal dictation path. A stop match ends the session and finalises the transcription.

The spoken phrase is removed from the audio before transcription begins, so it does not appear in the text you get back.

## Sensitivity

| Level | Best for |
| --- | --- |
| Low | Quiet rooms. Fewer false starts, but you may need to speak clearly. |
| Balanced | Most rooms and microphones. |
| High | Noisy rooms or quiet speech. More false starts. |

## Visual and audible feedback

Turn on **Visual feedback** to flash the pill when a phrase is recognised. Turn on **Audible feedback** to play a short cue.

## Turn it off

Turn off **Enable voice activation**. The warm microphone stream stops and the app no longer listens for the phrases.

## Troubleshooting

- **The app does not react to the start phrase.** Speak the phrase as two to five clear words. Try the High sensitivity level. Check that the microphone selected for dictation is the one you are speaking into.
- **Dictation starts on its own.** Lower the sensitivity or choose a less common start phrase.
- **The phrase appears in the transcript.** Update to the current version. The phrase is removed from the audio before transcription.
