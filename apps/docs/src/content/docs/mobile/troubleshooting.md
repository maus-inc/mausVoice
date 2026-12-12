---
title: "Android troubleshooting"
description: "Fix the common Android companion problems: no bubble, no insertion, microphone errors and provider failures."
sidebar:
  order: 4
---

## The floating control does not appear

1. Check that the field helper is on in Android Settings, Accessibility, mausVoice.
2. Check that the field is a normal editable text field. Password, payment, numeric, phone and search fields may be skipped or shown in a compact state.
3. Check that the overlay is enabled in mausVoice Settings.
4. Some manufacturers stop accessibility services after a reboot. Turn the service off and on again.

## The transcript is copied instead of inserted

mausVoice inserts only when the original field is still valid. If you switched apps, the field lost focus, or the editor rejects text replacement, the transcript goes to the clipboard. Paste it where you need it. This is intentional. The app does not overwrite a different field.

## The microphone does not start

- Grant microphone permission.
- Close other apps that are recording.
- Start dictation from the mausVoice app or the floating control while a visible screen is present. Android may reject a background start.
- On some manufacturers, allow mausVoice to run without battery restrictions.

## The provider returns an error

- Check the base URL and API key in Settings.
- Use an endpoint that accepts `POST /audio/transcriptions` with a Bearer key.
- A missing key, an expired key, a rate limit and a network failure are reported separately.
- If the style pass fails, mausVoice inserts the raw transcript and shows a notice.

## Link does not connect

The desktop Link v2 host is not part of this release. The Android client cannot complete a pairing until a desktop build provides that host. Do not open the legacy remote-output port to the internet.

## Review before insert is on, but nothing was inserted

Open mausVoice. The transcript appears in a review card. Choose Insert, Copy or Discard. A notification also opens the review screen.
