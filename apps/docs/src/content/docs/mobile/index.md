---
title: "Android companion"
description: "Install mausVoice on Android, dictate into any app, and understand the current Link boundary."
sidebar:
  order: 1
---

mausVoice for Android keeps your existing keyboard. It adds a small floating control above the keyboard when you focus a normal editable field. Tap the control, speak, and mausVoice inserts the transcript into that field.

The Android app is an early companion build. Local dictation works, and Link v2 pairs with a desktop build from this release line. The app does not replace your keyboard and does not ask to become the default input method.

## What you need

- Android 8.0 or newer.
- Microphone permission.
- Accessibility access for the floating control and text insertion.
- Notification permission for the recording status.
- An API key for one of the supported providers: OpenAI, Groq, Azure Speech, Deepgram, AssemblyAI, ElevenLabs, Gemini, or an OpenAI-compatible endpoint.

## First run

1. Open mausVoice and read the onboarding steps.
2. Grant microphone access.
3. Read the accessibility disclosure and continue to Android Settings. Turn on the mausVoice field helper.
4. Add your provider and API key in Settings.
5. Open any app, focus a text field, and tap the floating control.
6. Speak, then tap Stop. The transcript is inserted into the field. If insertion is unsafe, mausVoice copies it to the clipboard and tells you.

## What works in this build

- Local dictation through OpenAI, Groq, Azure Speech, Deepgram, AssemblyAI, ElevenLabs, Gemini, or a compatible batch endpoint.
- Optional post-processing with a style prompt on OpenAI-compatible providers.
- Personal dictionary and text replacement rules.
- Spoken commands for new lines and punctuation.
- History, Incognito and review before insert.
- Floating control size, opacity, idle dot and hide-on-keyboard-close.
- Chat companion with a configured provider.
- Desktop Link v2 pairing with scoped capabilities.
- Two-way sync for the personal dictionary and text replacements.
- Remote dictation start and cancel from the paired desktop.

## What is not in this build

- On-device transcription models.
- Streaming interim transcripts.
- Two-way sync for history, styles, chat, usage and agent records.

See the [feature parity matrix](https://github.com/maus-inc/mausVoice/blob/arena/0.1.6-consolidation/docs/mobile/feature-parity.md) for every disposition.

## Related pages

- [Permissions and privacy](./permissions/)
- [Link and sync](./link-and-sync/)
- [Troubleshooting](./troubleshooting/)
