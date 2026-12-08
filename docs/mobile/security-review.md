# Security review: Android companion and Link v2

## Scope

This review covers the Android client in `apps/android`, the shared protocol package in `packages/mobile-link`, and the desktop v2 host in `apps/desktop/src-tauri/src/system/link`. It does not certify real-device overlay or microphone behaviour, and it does not certify desktop projection for sync groups other than dictionary and replacements.

## Assets

- Microphone audio and the resulting transcript.
- Provider API keys.
- Paired-device credentials and TLS identity.
- User data in the sync groups.
- The focused field's text and selection, held only in memory during a take.

## Trust boundaries

1. The Android UI and the foreground service. The service is not exported.
2. The accessibility service. It reads only the focused editable node and never persists field content.
3. The Link socket. TLS with a pinned server certificate, then a per-device session.
4. The desktop host. It is the authority for capabilities and sync merges. The phone cannot grant itself a scope.
5. Provider HTTP endpoints. The API key is sent only to the configured base URL.

## Controls

| Threat | Control | Evidence |
|---|---|---|
| Plaintext remote control | Android uses WSS only. `usesCleartextTraffic` is false. The legacy TCP transport is not used. | `AndroidManifest.xml`, `link/LinkClient.kt`, `link/LinkTls.kt` |
| Wrong desktop identity | SHA-256 certificate fingerprint pinning. A mismatch fails closed. | `link/LinkTls.kt` |
| Replayed pairing | HMAC-SHA256 proof over both nonces and both device IDs. The PIN is never sent. | `core/PairingCrypto.kt`, `PairingCryptoTest` |
| Shared device secret | The pairing flow issues a credential per device. | `link/LinkManager.kt`, `LinkProtocol.kt` |
| Unauthorized command | Deny-by-default allowlist in `CommandAuthorization` for scopes the desktop grants the phone. Incoming desktop actions need explicit local consent in `RemoteControlPolicy`; text delivery and settings are off by default, and remote dictation start is denied until the phone owner opts in. | `CommandAuthorizationTest`, `RemoteControlPolicyTest` |
| Oversized or malformed frame | 1 MiB frame limit, 200-record sync limit, strict JSON decoding and typed messages. | `LinkProtocol.kt`, `LinkCodecTest` |
| Sensitive field capture | Password, payment, numeric, phone and own-app fields are ineligible. | `FieldEligibilityTest` |
| Accidental overwrite | The planner rebuilds the full text from the current value and selection. A stale target returns false and the clipboard fallback is used. | `TextInsertionPlannerTest` |
| Credential leak | API keys live in `EncryptedSharedPreferences`. They never enter sync or Link payloads. | `data/CredentialStore.kt` |
| Audio leak | The WAV stays in the app cache and is deleted after transcription, failure or cancel. | `DictationService.kt` |
| Hidden microphone capture | Capture starts only from a visible activity and a user action. The foreground notification stays visible. | `DictationService.kt`, `MainActivity.kt` |
| Overlay focus theft | The overlay is `FLAG_NOT_FOCUSABLE`. | `service/OverlayController.kt` |
| Accessibility overreach | The service is narrow, disclosed in-app, and does not set `isAccessibilityTool`. | `res/xml/accessibility_service_config.xml`, `MvAccessibilityDisclosureDialog` |

## Tests present

- `SyncMergeTest`: newer, older, tie, deletion, idempotence, append-only.
- `DictationStateMachineTest`: happy path, post-processing, cancel, failure, idle.
- `FieldEligibilityTest`: normal, search, password, numeric classes, own app, hidden, disabled, read-only.
- `TextInsertionPlannerTest`: cursor, selection, append, surrogate pair, invalid ranges.
- `ReconnectBackoffTest`: growth, cap, jitter, negative attempt.
- `CanonicalJsonTest`: key order, escapes, number normalization, array order.
- `LinkCodecTest`: round trip, unknown kind.
- `PairingCryptoTest`: known HMAC vector, constant-time comparison, token length, proof binding.
- `CommandAuthorizationTest`: scope required, dictionary scope, handshake allowed, default deny.
- `RemoteControlPolicyTest`: text and settings need explicit consent, sync follows the sync switch, revocation and session end are always accepted, unknown messages are denied.
- `SpokenCommandsTest`: commands, newlines, ordinary words untouched.

## Tests missing or blocked

- Instrumentation tests for the accessibility service, overlay attach and detach, and the microphone foreground service. No emulator or device is available in this environment.
- Real-device overlay layering above Gboard and a second keyboard. This is a named release limitation.
- Desktop host tests for TLS, pairing proof, session auth, revocation and capability checks. These run in `cargo test --lib system::link::`.
- End-to-end Link and sync tests. They need the desktop host and a device on the same LAN.
- Production signing. No release keystore exists in this environment. The Gradle signing path and `apksigner` verification were exercised with a throwaway key in `/tmp`; the key was deleted and nothing was committed.

## Residual risks

- A malicious app could present an editable field with a misleading label. Eligibility cannot infer intent from a label, so the control appears for any normal editable field that is not classified as sensitive.
- The held accessibility node may become stale. The code refreshes it and falls back to the clipboard, but a device test should confirm the behaviour across OEM skins.
- The desktop host is the security authority for remote commands. It is implemented, but an end-to-end Android-to-desktop session has not run in this environment.
