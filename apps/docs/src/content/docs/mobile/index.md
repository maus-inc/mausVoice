---
title: "Android companion"
description: "Install mausVoice on Android, dictate into any app, and understand the current Link boundary."
sidebar:
  order: 1
---

mausVoice for Android keeps your existing keyboard. It adds a small floating control above the keyboard when you focus a normal editable field. Tap the control, speak, and mausVoice inserts the transcript into that field.

The Android app is an early companion build. Local dictation works. Desktop Link pairing and bidirectional sync need a desktop build with the Link v2 host, which is not part of this release. The app does not replace your keyboard and does not ask to become the default input method.

## What you need

- Android 8.0 or newer.
- Microphone permission.
- Accessibility access for the floating control and text insertion.
- Notification permission for the recording status.
- An API key for an OpenAI-compatible transcription provider, or a provider that exposes the same route.

## First run

1. Open mausVoice and read the onboarding steps.
2. Grant microphone access.
3. Read the accessibility disclosure and continue to Android Settings. Turn on the mausVoice field helper.
4. Add your provider and API key in Settings.
5. Open any app, focus a text field, and tap the floating control.
6. Speak, then tap Stop. The transcript is inserted into the field. If insertion is unsafe, mausVoice copies it to the clipboard and tells you.

## What works in this build

- Local dictation through an OpenAI-compatible batch transcription endpoint.
- Optional post-processing with a style prompt.
- Personal dictionary and text replacement rules.
- Spoken commands for new lines and punctuation.
- History, Incognito and review before insert.
- Floating control size, opacity, idle dot and hide-on-keyboard-close.
- Chat companion with a configured provider.
- Android Link client and sync queue, ready for a desktop host.

## What is not in this build

- The desktop Link v2 host.
- End-to-end phone-to-desktop delivery and remote desktop dictation.
- On-device transcription models.
- Streaming interim transcripts.
- Provider adapters that need a non-OpenAI authentication shape.

See the [feature parity matrix](https://github.com/maus-inc/mausVoice/blob/arena/0.1.6-consolidation/docs/mobile/feature-parity.md) for every disposition.

## Related pages

- [Permissions and privacy](/mausVoice/docs/mobile/permissions/)
- [Link and sync](/mausVoice/docs/mobile/link-and-sync/)
- [Troubleshooting](/mausVoice/docs/mobile/troubleshooting/)
