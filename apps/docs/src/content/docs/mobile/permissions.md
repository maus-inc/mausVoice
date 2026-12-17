---
title: "Android permissions and privacy"
description: "What each Android permission is for, when mausVoice asks, and how to revoke it."
sidebar:
  order: 2
---

mausVoice asks only for permissions that a feature needs. You can decline an optional permission and keep using the parts that do not depend on it.

## Microphone

Used for dictation. mausVoice asks before the first recording. Capture runs in a microphone foreground service with a visible notification. The temporary WAV stays in the app cache and is deleted after transcription, failure or cancel. Incognito skips history and sync.

## Accessibility

Used for two narrow jobs: notice when a normal editable field is focused, and insert the transcript you asked for. The app shows a disclosure before it opens Android Settings. It does not read keystrokes, collect unrelated screen content, or act on other apps. It skips password, payment, numeric, phone and other sensitive fields. It is not a keyboard and does not set `isAccessibilityTool`.

Turn it off at any time in Android Settings, Accessibility, mausVoice.

## Notifications

Used for the recording status and a transcript-ready review notice. Android 13 and newer ask for this permission. Without it, dictation still works while the app is visible, but the status notification is hidden.

## Display over other apps

The accessibility overlay does not need the general display-over-other-apps permission. If a future build adds a different overlay type, the app will ask separately.

## Local network

Android 17 and newer require local network access for direct LAN discovery and pairing. mausVoice asks only when you open the Link screen. The permission is not used for dictation or any other feature.

## Camera

Used only when you scan a pairing QR code. The camera is not opened otherwise.

## What mausVoice does not do

- No telemetry.
- No background upload of audio.
- No storage of field contents from accessibility events.
- No API key in a sync payload, a log or a remote response.
- No cleartext network traffic.
