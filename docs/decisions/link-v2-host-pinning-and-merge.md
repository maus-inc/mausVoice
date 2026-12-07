# Link v2 host pins TLS and merges per group

Date: 2026-12-07

## Decision

The desktop Link v2 host generates its own self-signed certificate under the
app data directory, advertises the SHA-256 fingerprint over mDNS without any
secret, and pins that fingerprint on the phone after pairing. Pairing uses a
one-time PIN that never crosses the wire. Both sides prove knowledge of it with
HMAC-SHA256 over the server nonce, the client nonce and both device ids.

Paired devices receive their own credential and scope list. Every WebSocket
message is decoded into a typed variant and checked against the device's
scopes before a handler runs. Revocation marks the credential revoked and
closes every live session for that device.

Sync uses a per-group merge model. `history`, `chat` and `usage` are
append-only. The other groups compare `(updatedAt, originDeviceId)` and a
tombstone wins an exact tie. `sync_records` keeps a revision number so a
phone can pull with a monotonic cursor.

The Android client never registers an input method service. It uses
`TYPE_ACCESSIBILITY_OVERLAY` for the floating control and the accessibility
service to insert text into the focused field, so the user's keyboard is
untouched.

## Evidence

- `apps/desktop/src-tauri/src/system/link/server.rs` covers pairing, session
  authentication, capability checks, text delivery, settings, sync and
  dictation commands. The end-to-end test pairs over TLS, authenticates a
  WebSocket, delivers text twice, pushes and pulls a sync record, updates a
  setting, sends dictation start and cancel, and revokes the device.
- `apps/android/app/src/main/kotlin/com/mausvoice/mobile/core/PairingCrypto.kt`
  builds the same proof strings. `packages/mobile-link/protocol/vectors.json`
  is the shared fixture.
- `apps/android/app/src/main/AndroidManifest.xml` registers an accessibility
  service and no input method service.

## Trade-offs

- Port 5353 may already belong to Avahi or another DNS-SD responder. The host
  logs the failure and keeps running, and the phone can pair by address.
- The host binds every interface. Pairing still requires the one-time PIN and
  the device only trusts a pinned certificate, but a user on an untrusted
  network should pair on a trusted one.
- Dictation control emits Tauri events that the renderer already handles for
  hotkeys. It does not call Rust recording commands directly, so the renderer
  remains the owner of session state.

## Follow-up

The Android release build and installer pipeline are outside this change. The
desktop host and the Android client are both present, and the Android debug
build is the verification target until a signed release is approved.
