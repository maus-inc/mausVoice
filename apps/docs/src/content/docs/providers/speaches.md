---
title: "Speaches"
description: "Connect mausVoice to a separately operated Speaches transcription server and model."
sidebar:
  order: 10
---

Speaches is a self-hosted **transcription-only** route. It is separate from mausVoice's bundled Local mode: you install, expose, secure, and load models in the Speaches server yourself.

Add it under **Settings → AI and processing → AI transcription → API**. The form defaults to `http://localhost:8000` and `Systran/faster-whisper-large-v3`; it does not ask for an API key. **Test** calls `/health`. During transcription, a supported secure/reachable endpoint can use Speaches' OpenAI Realtime-compatible WebSocket route. mausVoice supplies the Realtime transcription intent and uses the model configured by the server; the optional model field is also used by the batch route. This live route can produce transcript updates while recording. Endpoints that cannot use secure `wss://` or loopback-only `ws://` stay on batch: mausVoice posts multipart WAV audio to `/v1/audio/transcriptions` with the configured model plus language and dictionary-derived prompt when present.

The batch route uses retained audio after release. Recordings longer than 60 seconds are divided into 60-second segments with five seconds of overlap, up to three requests run concurrently, and overlapping text is merged. If a Realtime session cannot start or confirm a complete transcript, the app may use same-provider batch recovery for that take and records a warning. It never silently switches to a different transcription provider.

A passing health check proves only that the endpoint answers. Confirm the model ID exists in the server's `/v1/models` catalog and make a short dictation. Because mausVoice sends no Speaches authorization header, do not expose the default service directly to an untrusted network. Put authentication/TLS in a controlled proxy if needed and account for that proxy when choosing the base URL.

`localhost` means the computer running the desktop app, not an unrelated Docker container or another device. Publish the container port to that host, or use a reachable hostname. Avoid a trailing path that already includes `/v1`; mausVoice appends the runtime paths itself.
