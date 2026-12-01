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

## Accents and languages

Recognition compares normalised text from the local transcription model, so it is not tied to one accent. English, including Nigerian English, works with the same model as dictation. If a phrase is not recognised in your accent, record three samples to check it, then try a different wording or the High sensitivity level. More languages can be added as the bundled transcription model adds them.

## Sensitivity

| Level | Best for |
| --- | --- |
| Low | Quiet rooms. Fewer false starts, but you may need to speak clearly. |
| Balanced | Most rooms and microphones. |
| High | Noisy rooms or quiet speech. More false starts. |

## Test and record your phrases

Each phrase row has two actions. **Test** records a short clip and reports whether the phrase was recognised, without saving the clip. **Record sample** saves the clip when **Keep recordings on this device** is on.

To configure a phrase by voice, record at least three samples. The row counts the recognised samples and shows **Confirmed with 3 samples** once the phrase works with your voice and accent. You can record more than three. A sample that is not recognised is listed as **Not detected** and does not count, so record again until three are recognised.

Turn voice activation off to test or record, because the worker owns the microphone while it is on.

## Manage your recordings

Saved samples appear under **Saved recordings**. Each row shows what the model heard, when it was recorded, and its length. Use the play button to replay a clip, the refresh button to record a replacement, and the trash button to delete it. **Delete all** removes every clip after a confirmation.

When **Keep recordings on this device** is off, new samples are not saved and the three-sample check needs it on. Clips saved before the phrase changed are marked **Recorded for a different phrase**, so you can replace them.

## Visual and audible feedback

Turn on **Show a visual cue** to show the dictation pill when a phrase is recognised. Turn on **Play a sound** to hear a short cue.

## Turn it off

Turn off **Hands-free voice activation**. The warm microphone stream stops and the app no longer listens for the phrases. If a voice-activated take is running, turning the feature off ends that take.

## Microphone permissions

Voice activation uses the same microphone permission as dictation. On macOS, allow microphone access for mausVoice in **System Settings → Privacy & Security → Microphone**. On Windows, allow microphone access in **Settings → Privacy → Microphone**. On Linux, the app needs access to the selected input device.

If the microphone is denied, busy, or disconnected, the Voice activation card shows **Unavailable** and explains what to fix. The app keeps your enabled preference and tries to recover when the device returns. It does not turn the preference off for you.

## Privacy

- The feature is off until you turn it on.
- Wake and stop recognition run on this computer. No idle audio is sent to a transcription provider.
- Only the dictation audio follows your configured transcription provider, exactly as manual dictation does.
- Audio buffers are held in memory, bounded, and cleared when you turn the feature off or quit the app.
- Retained samples are WAV files in the app data directory. They never leave the device, and you can delete them at any time.

## Bluetooth headsets

Holding a Bluetooth microphone keeps the headset in its call profile. Playback sounds like a phone call and the battery drains faster while voice activation is on. Use a wired or built-in microphone if you need full playback quality, or turn voice activation off when you are not using it.

## Performance

Recognition runs on the CPU through the local sidecar. It stays responsive on older machines by transcribing only speech segments, not idle audio. Expect higher CPU use while you speak and lower use while armed and silent. A slower machine may take longer to finalise each phrase.

## Supported platforms

Voice activation ships in the Windows, macOS, and Linux builds. The microphone permission steps differ per platform, and the app uses each platform's native audio capture. Supported platforms match the installers the release workflow produces.

## Troubleshooting

- **The app does not react to the start phrase.** Speak the phrase clearly, without rushing. Try the High sensitivity level. Check that the microphone selected for dictation is the one you are speaking into.
- **Dictation starts on its own.** Lower the sensitivity or choose a less common start phrase.
- **The phrase appears in the transcript.** Update to the current version. The phrase is removed from the recording and the transcript.
- **The card says Unavailable.** Check the microphone permission and that the selected device is connected. The app retries when the device returns and keeps your enabled preference.
- **A sample is marked Recorded for a different phrase.** The phrase changed after the sample was saved. Record a replacement from the Saved recordings row.
- **Playback sounds like a phone call.** A Bluetooth headset is in its call profile while the microphone is held. Switch to a wired or built-in microphone, or turn voice activation off.
