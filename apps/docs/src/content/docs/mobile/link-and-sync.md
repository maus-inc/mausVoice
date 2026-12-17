---
title: "Link and sync"
description: "How the Android companion is designed to pair with a desktop, what syncs, and what this build does not include."
sidebar:
  order: 3
---

Link is the secure companion channel between Android and a desktop. It is designed around a versioned protocol, pinned TLS identity, per-device credentials and explicit capability scopes.

## Current status

The desktop Link v2 host and the Android client are both implemented. From Settings, Multi-device, Secure phone link you can start the host, show a one-time PIN, approve or reject a pairing request, and revoke a device.

These flows are implemented on both sides:

- Discovery over `_mausvoice._tcp` when port 5353 is free. Manual address entry still works when another responder owns that port.
- Pinned TLS pairing with a one-time PIN and an HMAC-SHA256 proof.
- Phone-to-desktop text delivery with idempotent event ids.
- Bidirectional sync for all eleven groups. The phone queues edits durably, the desktop projects them into its own tables, and desktop changes flow back to the phone.
- Remote dictation start and cancel. The desktop runs the same visible recording path a hotkey uses, and publishes `pending`, `recording`, `transcribing`, `inserting`, `done` or `error` for the command, or `cancelled` for a cancel. `post_processing` is reserved and unused in this build.
- Settings reads and writes through the capability-scoped session.
- Remote history, styles, agent, chat and usage control through the same scoped sync channel.
- Device rename and revocation from the desktop settings page.

The Android app never becomes the system keyboard. It uses a floating accessibility overlay to start and stop dictation and to insert text into the focused field. Your existing keyboard keeps working.

The older desktop-to-desktop remote output feature still exists for compatibility. Do not expose its port beyond your LAN.

## Design

- Discovery uses a versioned mDNS service, `_mausvoice._tcp`, with protocol version, device ID, capabilities and certificate fingerprint. No secret is advertised.
- Pairing uses a short-lived window, a one-time PIN and an HMAC-SHA256 proof over both nonces and both device IDs. The PIN is never sent.
- The TLS certificate fingerprint is pinned after pairing. A mismatch fails closed.
- Each paired device gets its own random credential and its own scope list.
- Live sessions use WSS. Heartbeats, reconnect backoff and revocation are part of the protocol.
- The desktop host is the authority for capabilities the phone asks for. The phone cannot grant itself a scope.
- Incoming desktop actions are separate. Text delivery and settings stay off until the phone owner enables them on the Link screen. Remote dictation start stays denied until the phone owner enables it there.
- A PIN pairing shows the full certificate fingerprint on the phone. Compare it with the desktop Link screen after the desktop approves. A PIN cannot prove the host before the challenge, so a mismatch means you should forget the pairing. QR pairing also checks the fingerprint carried by the code.

## Sync groups

The protocol defines eleven groups: `profile`, `preferences`, `providers`, `styles`, `dictionary`, `replacements`, `history`, `chat`, `usage`, `targets` and `agent`. Every group has a capture path on the device that owns it and a projection on the other side. Providers, desktop apps and agent settings are read-only on the phone.

- `profile` carries name, bio, company, title, preferred language, styling mode and selected tones.
- `preferences` carries portable dictation settings such as language, incognito, review-before-insert, spoken commands and auto-learn. Overlay geometry is a phone-only setting and stays on the phone.
- `providers` carries provider names, models and endpoints. API keys never leave the device that owns them.
- `styles` carries tone names and prompt templates.
- `dictionary` and `replacements` carry terms and rules.
- `history` carries transcript text, timestamp and model metadata. Incognito takes are never written to the sync store.
- `chat` carries conversations and messages. On the desktop, conversation records create the parent row and message records reference it. The phone groups messages by conversation id and does not store conversation metadata.
- `usage` carries word counts keyed by a stable event id, so replaying an event never double counts.
- `targets` carries desktop app names. The phone shows them read-only and cannot target a desktop app.
- `agent` carries agent mode, iteration limit and permission timeout. Tool permissions and approval payloads stay local.

`history`, `chat` and `usage` are append-only. The other groups use last-writer-wins with `(updatedAt, originDeviceId)`, and a deletion wins an exact tie. Every record carries a schema version, an origin sequence and a tombstone flag. The phone queue survives a restart, and its cursor is keyed by paired desktop and group. Desktop writes made while projecting an inbound record are suppressed by `link_sync_suppress`, so a projected row does not echo back as a new change.

These stay local and never sync:

- Raw audio.
- API keys and provider credentials.
- TLS private keys and paired-device secrets.
- Agent tool permissions and approval payloads.
- Remote-control consent toggles.
- Hotkeys, microphone routes, local model paths and GPU settings.
- Logs, diagnostics and crash dumps.
- Incognito records.

## Revocation

A desktop owner can rename and revoke a device, and review the scopes granted at pairing. Revocation ends existing sessions and rejects future commands. The phone can forget the pairing locally and shows the desktop as unavailable until it is paired again.

## Desktop host

The host lives in `apps/desktop/src-tauri/src/system/link`. It owns:

- A self-signed TLS identity, stored under the app data directory, with its SHA-256 fingerprint pinned by the phone after pairing.
- A one-time pairing window. The PIN is never sent over the wire. Both sides prove knowledge of it with HMAC-SHA256 over both nonces and both device ids.
- Per-device credentials and capability scopes. A session cannot use a scope the host did not grant.
- A WebSocket session endpoint with heartbeats, duplicate suppression and revocation that closes live sessions.
- A SQLite-backed sync store with per-group merge rules.
- Typed handlers for text delivery, settings, sync and dictation control.

The host never exposes raw Tauri commands, SQL or the filesystem. Every inbound message is decoded into a typed variant and checked against the device's scopes before it reaches a handler.
