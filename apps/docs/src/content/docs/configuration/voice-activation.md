---
title: "Voice activation"
description: "Start and stop dictation with your voice using an offline start and stop phrase."
sidebar:
  order: 12
---

Voice activation lets you start dictation by speaking a start phrase and stop it by speaking a stop phrase. Wake and stop detection run on this computer. Only the dictation audio that follows a match is handled like any other dictation, including a cloud provider if you configured one.

The feature is off by default. Turn it on in **Settings → Dictation → Voice activation**.

## Before you enable it

- The microphone stays active while voice activation is on. The Voice activation card shows whether it is listening.
- Recognition runs through a local speech model in the transcription sidecar. It does not use an API provider.
- The first enable downloads the SenseVoice model, about 226 MB, plus a small voice activity model. While it downloads, the toggle row reads "Preparing the local speech model. The first run downloads about 226 MB." The download card below it shows the transfer. See [The model download](#the-model-download).
- The phrases are personal. Choose phrases you do not say in normal speech.

## The model download

The download card under the toggle reports each transfer.

- A running transfer shows a percentage when the sidecar reports one, and an indeterminate bar when it does not. When the bytes arrive, the card reads **Verifying the speech model...** while it checks the file.
- **Cancel** stops the transfer and leaves the card reading that it was cancelled, with a **Download** button to start again.
- The card offers no **Pause** action. When the sidecar reports the transfer paused, which happens when another feature pauses the shared job, the card says so and offers **Resume**.
- A transfer that fails, including a file that fails validation, shows the reason with a **Retry** button.
- If the app cannot stop a transfer, the card says the download could not be cancelled and keeps showing its progress and **Cancel** button. The transfer is still running at that point.
- The card follows the transfer when you leave Settings and come back, because the state lives outside the dialog.
- Another feature can need the same model. If local dictation is installing it when you turn voice activation off, the transfer keeps running and the card closes, because cancelling would stop that install too.

Keyboard focus moves to the next control when the transfer stops: **Retry** or **Download** on a stopped transfer, and the **Hands-free voice activation** switch when the download succeeds and the card closes.

## Set the phrases

1. Open **Settings → Dictation → Voice activation**.
2. Enter a **start phrase** and a **stop phrase**. The defaults, Hey Maus and Stop listening, work without changes.
3. Use **Test** next to each phrase to check that it is recognised.
4. Turn on **Hands-free voice activation**.
5. Choose a **sensitivity** level.

A phrase needs 2 to 64 characters and at least one letter or number. The start and stop phrases must differ, and neither phrase may contain the other.

## How recognition works

While voice activation is armed, the app keeps a warm microphone stream and sends it to the local sidecar. The sidecar runs a Silero voice activity detector on the stream. When speech ends, SenseVoice transcribes the segment and returns per-token timestamps, and the app compares the text with your phrases. The timestamps place the phrase boundary on the words themselves, so speech spoken in the same breath is kept. A start match begins the normal dictation path. A stop match ends the session and finalises the transcription.

The spoken phrase is removed from the recording and the transcript, so it does not appear in the text you get back.

## Accents and languages

Recognition compares normalised text from SenseVoice, so it is not tied to one accent. The model supports English, Mandarin, Cantonese, Japanese and Korean, and the phrase matcher sends your configured dictation language. Accented English, including Nigerian English, depends on how the model was trained. Test your phrase with **Test**, and if it is not recognised, record three samples, try a different wording, or use the High sensitivity level.

## Sensitivity

| Level | Best for |
| --- | --- |
| Low | Quiet rooms. Fewer false starts, but you may need to speak clearly. |
| Balanced | Most rooms and microphones. |
| High | Noisy rooms or quiet speech. More false starts. |

## Test and record your phrases

Each phrase row has two actions. **Test** records a short clip and reports whether the phrase was recognised. The clip is not saved. **Record phrase** opens a flow that reads the phrase from your voice and saves samples while **Keep recordings on this device** is on.

To configure a phrase by voice, choose **Record phrase** and say the phrase three times. The flow reads the phrase from what the local model hears, shows each sample, and lets you edit the phrase before saving. Three samples are required, and you can record more. A sample that is not recognised is listed as **Not detected**.

Turn voice activation off to test or record, because the worker owns the microphone while it is on.

## Manage your recordings

Saved samples appear in the recordings section of the dialog. Each row shows what the model heard, when it was recorded, and its length. Use the play button to replay a clip, the refresh button to record a replacement, and the trash button to delete it. **Delete all** removes every clip after a confirmation.

When **Keep recordings on this device** is off, new samples are not saved. Clips saved before the phrase changed are marked **Recorded for a different phrase**, so you can replace them.

## Visual and audible feedback

Turn on **Show a visual cue** to show the dictation pill when a phrase is recognised. Turn on **Play a sound** to hear a short cue.

## Turn it off

Turn off **Hands-free voice activation**. The warm microphone stream stops and the app no longer listens for the phrases. If a voice-activated take is running, turning the feature off ends that take. If stopping fails before the setting is saved, the setting stays on. The app shows a warning that the microphone may still be listening. If stopping fails after the setting is saved off, the setting reads off while the microphone may still be listening. The app shows the same warning.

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

The Silero detector runs on the CPU while the feature is armed. SenseVoice runs only on speech segments, not idle audio, so a quiet room stays cheap. Expect higher CPU use while you speak and lower use while armed and silent. A slower machine may take longer to finalise each phrase.

## Supported platforms

| Platform | Installer | Build workflow |
| --- | --- | --- |
| Windows | `.msi` / `.exe` | `.github/workflows/build-desktop.yml` |
| macOS | `.dmg` | `.github/workflows/build-desktop.yml` |
| Linux | `.AppImage` / `.deb` | `.github/workflows/build-desktop.yml` |

The microphone permission steps differ per platform, and the app uses each platform's native audio capture. Hardware validation on each platform is still pending, and Linux CI checks do not prove the Windows or macOS capture paths.

## Troubleshooting

- **The app does not react to the start phrase.** Speak the phrase clearly, without rushing. Try the High sensitivity level. Check that the microphone selected for dictation is the one you are speaking into.
- **Dictation starts on its own.** Lower the sensitivity or choose a less common start phrase.
- **The phrase appears in the transcript.** Update to the current version. The phrase is removed from the recording and the transcript.
- **The card says Unavailable.** Check the microphone permission and that the selected device is connected. The app retries when the device returns and keeps your enabled preference.
- **A sample is marked Recorded for a different phrase.** The phrase changed after the sample was saved. Record a replacement from the Recordings row.
- **Playback sounds like a phone call.** A Bluetooth headset is in its call profile while the microphone is held. Switch to a wired or built-in microphone, or turn voice activation off.
