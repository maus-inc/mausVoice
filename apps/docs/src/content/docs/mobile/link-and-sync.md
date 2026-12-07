---
title: "Link and sync"
description: "How the Android companion is designed to pair with a desktop, what syncs, and what this build does not include."
sidebar:
  order: 3
---

Link is the secure companion channel between Android and a desktop. It is designed around a versioned protocol, pinned TLS identity, per-device credentials and explicit capability scopes.

## Current status

The Android client and the shared protocol contracts are implemented. The desktop Link v2 host is not part of this build. That means:

- The Android app cannot pair with a desktop in this release.
- Phone-to-desktop delivery, remote desktop dictation and bidirectional sync are not available end to end.
- The older desktop-to-desktop remote output feature still exists for compatibility. Do not expose its port beyond your LAN.

Do not treat the presence of the Link screen as proof that a session works. The app shows the connection state it actually has.

## Design

- Discovery uses a versioned mDNS service, `_mausvoice._tcp`, with protocol version, device ID, capabilities and certificate fingerprint. No secret is advertised.
- Pairing uses a short-lived window, a one-time PIN and an HMAC-SHA256 proof over both nonces and both device IDs. The PIN is never sent.
- The TLS certificate fingerprint is pinned after pairing. A mismatch fails closed.
- Each paired device gets its own random credential and its own scope list.
- Live sessions use WSS. Heartbeats, reconnect backoff and revocation are part of the protocol.
- The desktop host is the authority for capabilities the phone asks for. The phone cannot grant itself a scope.
- Incoming desktop actions are separate. Text delivery and settings stay off until the phone owner enables them on the Link screen. Remote dictation start stays denied until the desktop host exists.

## Sync groups

The groups are `profile`, `preferences`, `providers`, `styles`, `dictionary`, `replacements`, `history`, `chat`, `usage`, `targets` and `agent`.

`history`, `chat` and `usage` are append-only. The other groups use last-writer-wins with `(updatedAt, originDeviceId)`, and a deletion wins an exact tie. Every record carries a schema version, an origin sequence and a tombstone flag.

These stay local and never sync:

- Raw audio.
- API keys and provider credentials.
- TLS private keys and paired-device secrets.
- Hotkeys, microphone routes, local model paths and GPU settings.
- Logs, diagnostics and crash dumps.
- Incognito records.

## Revocation

A desktop owner can rename, review, disable or revoke a device. Revocation is designed to end existing sessions and reject future commands. The phone can forget the pairing locally and shows the desktop as unavailable until it is paired again.

## What the desktop must add

A desktop build needs a Link v2 host with TLS, mDNS, pairing approval, device storage, capability checks and typed command handlers. The host must not expose raw Tauri commands, SQL or the filesystem. Until that host exists, Link remains a client-side contract and a documented gap.
