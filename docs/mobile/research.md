# Mobile research notes

This document records the sources used for the Android work and separates what was verified in this checkout from what remains a reference.

## Repository baseline

Verified in this checkout:

- The desktop renderer is React 19 with Zustand and MUI under `apps/desktop/src`.
- The Rust backend is under `apps/desktop/src-tauri/src`.
- The current remote output is `system/remote_receiver.rs`, `system/remote_sender.rs` and `system/remote_channel.rs`. The receiver binds a plain TCP listener and the protocol is newline-delimited JSON.
- `apps/docs/src/content/docs/configuration/multi-device-output.md` documents the legacy transport.
- `packages/types/src/remote.types.ts` limits the platform union to Windows and macOS.
- The release workflow is `.github/workflows/release.yml`.
- The desktop schema has the tables listed in `docs/mobile/sync-data-inventory.md`.
- No Android project existed before this branch. `apps/android` is new.

## Voquill reference

Source: `https://github.com/voquill/voquill`.

Verified by fetching `mobile/android/app/src/main/AndroidManifest.xml` on 2026-12-07:

- The manifest declares `RECORD_AUDIO`, `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE` and `FOREGROUND_SERVICE_DATA_SYNC`.
- It sets `android:usesCleartextTraffic="true"`.
- It registers a `VoquillIME` service.

What was reused: the general shape of a microphone foreground service and the permission set.

What was rejected: the IME as the primary interaction, cleartext traffic to any network host, and a Flutter runtime. mausVoice sets `usesCleartextTraffic="false"`, permits cleartext only to loopback for an on-device provider, does not declare an IME service, and uses a native accessibility overlay.

## Mornye Link reference

Source: `https://github.com/mornyeapp/Mornye`.

Verified by fetching `lib/services/link/link_protocol.dart` on 2026-12-07:

- The protocol version is `1`.
- The mDNS service type is `_mornye._tcp`.
- The desktop serves HTTPS, an API under `/mornye/v1` and a WebSocket at `/mornye/v1/ws`.
- The port range is 47710 to 47729.

What was reused as architecture: versioned protocol, mDNS service metadata, HTTPS plus WebSocket, pinned certificate identity, per-device credentials, explicit pairing and a sync store with tombstones.

What was not copied: the Mornye service name, port range, endpoints, media-specific sync payloads and any optional public endpoint. mausVoice uses `_mausvoice._tcp`, protocol version `2` and its own message schema.

## Android platform references

The implementation follows the platform contracts below. The links are the upstream documentation used to choose the API surface.

- Local network permission and picker: `https://developer.android.com/privacy-and-security/local-network-permission`.
- `NsdManager`: `https://developer.android.com/reference/kotlin/android/net/nsd/NsdManager`.
- Background audio changes: `https://developer.android.com/about/versions/17/changes/bg-audio`.
- Foreground-service background-start restrictions: `https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start`.
- Microphone foreground-service type: `https://developer.android.com/reference/android/content/pm/ServiceInfo#FOREGROUND_SERVICE_TYPE_MICROPHONE`.
- Overlay layering: `https://developer.android.com/reference/android/view/WindowManager.LayoutParams#TYPE_APPLICATION_OVERLAY`.
- Accessibility disclosure: `https://support.google.com/googleplay/android-developer/answer/10964491`.
- `ACTION_SET_TEXT`: `https://developer.android.com/reference/android/view/accessibility/AccessibilityNodeInfo#ACTION_SET_TEXT`.
- App signing: `https://developer.android.com/studio/publish/app-signing`.

These were used as design constraints. No real device was available in this environment, so the device-specific claims in the issue remain unverified. The exact gaps are in `docs/mobile/security-review.md` and the final report.

## Protocol vectors

`packages/mobile-link/protocol/vectors.json` carries:

- Message vectors with canonical JSON.
- Pairing HMAC vectors.
- Sync merge vectors.
- Capability, error-code and sync-group lists.

Kotlin tests in `apps/android/app/src/test/kotlin/com/mausvoice/mobile/core/CoreLogicTest.kt` cover canonical JSON, HMAC, merge rules, authorization, field eligibility, insertion planning, backoff, spoken commands and the dictation state machine. The TypeScript package has its own Vitest suite against the same file.
