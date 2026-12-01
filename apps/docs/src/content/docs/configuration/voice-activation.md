---
title: "Voice activation"
description: "Start and stop dictation with your voice using an offline start and stop phrase."
sidebar:
  order: 12
---

Voice activation lets you start dictation by speaking a start phrase and stop it by speaking a stop phrase. Both phrases are recognised on this computer. No audio leaves the machine.

The feature is off by default. Turn it on in **Settings → Dictation → Voice activation**.

## Before you enable it

- The microphone stays active while voice activation is on. The Voice activation card shows whether it is listening.
- Recognition runs through the bundled local transcription sidecar. It does not use an API provider.
- The phrases are personal. Choose phrases you do not say in normal speech.

## Set the phrases

1. Open **Settings → Dictation → Voice activation**.
2. Enter a **start phrase** and a **stop phrase**. The defaults, Hey Maus and Stop listening, work without changes.
3. Use **Test** next to each phrase to check that it is recognised.
4. Turn on **Hands-free voice activation**.
5. Choose a **sensitivity** level.

A phrase needs at least two characters and at least one letter. The start and stop phrases must differ.

## How recognition works

While voice activation is armed, the app keeps a warm microphone stream and runs a voice activity detector on it. When speech ends, the segment is transcribed by the local sidecar and compared with your phrases. A start match begins the normal dictation path. A stop match ends the session and finalises the transcription.

The spoken phrase is removed from the recording and the transcript, so it does not appear in the text you get back.

## Sensitivity

| Level | Best for |
| --- | --- |
| Low | Quiet rooms. Fewer false starts, but you may need to speak clearly. |
| Balanced | Most rooms and microphones. |
| High | Noisy rooms or quiet speech. More false starts. |

## Test your phrases

Each phrase row has a **Test** button. It records a short clip and reports whether the phrase was recognised, so you can check your voice and accent before you turn the feature on. Turn voice activation off to test phrases, because the worker owns the microphone while it is on.

When **Keep recordings on this device** is on, each test clip is saved so you can replay it. Turn the setting off to stop saving new clips. Recordings never leave this device, and you can delete them one by one or with **Delete all**.

## Visual and audible feedback

Turn on **Show a visual cue** to show the dictation pill when a phrase is recognised. Turn on **Play a sound** to hear a short cue.

## Turn it off

Turn off **Hands-free voice activation**. The warm microphone stream stops and the app no longer listens for the phrases. If a voice-activated take is running, turning the feature off ends that take.

## Troubleshooting

- **The app does not react to the start phrase.** Speak the phrase clearly, without rushing. Try the High sensitivity level. Check that the microphone selected for dictation is the one you are speaking into.
- **Dictation starts on its own.** Lower the sensitivity or choose a less common start phrase.
- **The phrase appears in the transcript.** Update to the current version. The phrase is removed from the recording and the transcript.
