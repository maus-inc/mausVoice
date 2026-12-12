# Android companion architecture decision record

Status: accepted for the Android slice on `arena/0.1.6-consolidation`.
Date: 2026-12-07.

## Context

mausVoice is a Tauri 2 desktop application with a React 19 renderer and a Rust backend. The Android work must preserve the user's keyboard, provide a floating dictation control, insert text into the focused field, pair securely with a desktop and sync user data. The desktop repository now carries both the Android project and the Link v2 host.

## Decisions

### D1. Native Kotlin with Jetpack Compose

The Android app is a single-activity Compose application in `apps/android`. Compose keeps the mausVoice design tokens, typography and spacing close to the desktop renderer without embedding a web view. A Flutter or React Native shell would add a second runtime and make the accessibility and overlay boundaries harder to audit.

Alternatives: Flutter (the old Voquill stack), React Native, a WebView dashboard. All were rejected because the product needs a small native surface around `AccessibilityService`, `WindowManager` and `AudioRecord`.

Reversal: the protocol and stores are plain Kotlin, so a different UI toolkit can reuse them.

### D2. Accessibility service for focus detection and insertion

`MausVoiceAccessibilityService` subscribes to window state, focus and text-selection events. It reads only the focused editable node, evaluates `FieldEligibility`, and holds a short-lived copy of the node identity. It never walks the full tree, captures key events or stores field contents.

`TextInsertionPlanner` rebuilds the field string from the current text and selection, then uses `ACTION_SET_TEXT`. `ACTION_SET_TEXT` alone would replace the whole field, so the planner never calls it with only the transcript. If the held node is stale, or its package, class, view ID or window ID changed, insertion returns false and the service copies the transcript to the clipboard.

Alternatives: a custom IME (rejected by the product decision), `InputConnection` from a keyboard (requires an IME), and `ACTION_PASTE` only (does not work in every editor). The accessibility path is the narrowest API that can detect a third-party field and insert into it.

Reversal: replace the service with an IME only if the product decision changes. The planner and eligibility rules are independent of the service.

### D3. Floating control above the keyboard

`OverlayController` adds a `TYPE_ACCESSIBILITY_OVERLAY` window through the accessibility service. That type is above application windows and below the IME, so the control is positioned above the keyboard inset. It is `FLAG_NOT_FOCUSABLE` and `FLAG_NOT_TOUCH_MODAL`, so it does not steal focus from the field. `FloatingControlView` draws the mausVoice squircle, supports a compact state and a dot state, and uses the size and opacity preferences.

`TYPE_APPLICATION_OVERLAY` was rejected because Android documents it below the IME. A real-device comparison is still required; the code falls back to the app's manual dictation entry when the overlay or accessibility service is unavailable.

### D4. Microphone capture in a foreground service

`DictationService` is a `microphone` foreground service. It starts only from `MainActivity`, which is a visible activity, so the start path does not rely on a background service exemption. The overlay sends `EXTRA_START_DICTATION` to `MainActivity`; after the service starts, the activity finishes and the previous app regains focus.

The service requests audio focus with `AudioFocusRequest`, registers `ACTION_AUDIO_BECOMING_NOISY`, bounds a take at five minutes, and abandons focus and unregisters the receiver on every stop, cancel, failure and destroy path. `WavRecorder` writes 16 kHz mono 16-bit PCM to a cache file and releases the `AudioRecord` on all paths.

### D5. Provider adapters over desktop SDK reuse

Android talks HTTP directly through OkHttp. Pulling a Node SDK or the Rust sidecar into the app is not possible. `OpenAiCompatibleProvider` implements the OpenAI multipart transcription route and the chat-completions route. `ProviderAdapters.kt` adds the Azure Speech, Deepgram, AssemblyAI, ElevenLabs and Gemini batch routes. `AzureOpenAiProvider` builds deployment paths and sends the `api-key` header for transcription, rewrite and chat. `GladiaProvider` adds the batch upload route and a live PCM WebSocket session with bounded reconnects that buffer audio while the socket is down. Provider URLs use HTTPS, except loopback HTTP on `127.0.0.1` or `localhost`, and the app rejects cleartext to any other host before a key is sent. A provider is listed as selectable only when its adapter exists.

### D6. Protected credential storage

`CredentialStore` uses `EncryptedSharedPreferences` with an Android Keystore master key. Keys never enter `AppPreferences`, the sync queue, logs or a Link response.

### D7. Shared protocol contracts with cross-tested vectors

The wire contract lives in `packages/mobile-link/src/index.ts` and `packages/mobile-link/protocol/vectors.json`. Kotlin mirrors it in `core/LinkProtocol.kt` and `core/CanonicalJson.kt`. Both sides are tested against the same canonical message vectors, HMAC vectors and sync merge vectors. A field rename on one side fails a test instead of failing between two devices.

The TypeScript package is the source of truth for the vectors. `pnpm --filter @maus-inc/mobile-link gen:vectors` regenerates them from the same codec and merge functions the runtime uses.

### D8. Link client with pinned TLS and per-device credentials

`link/LinkTls.kt` pins the SHA-256 fingerprint of the server certificate. `LinkClient` opens a WSS session and waits for `SessionWelcome` before it reports ready. `LinkManager` handles pairing, reconnects with bounded jittered backoff, heartbeat, session close and revocation. `CommandAuthorization` is a deny-by-default allowlist for scopes the desktop grants the phone, and a dictionary `SyncPush` also needs `DICTIONARY_MANAGE`. Incoming desktop actions use a separate local consent model in `RemoteControlPolicy`: text delivery and settings are off until the phone owner enables them in the Link screen, and remote dictation start is denied until the phone owner opts in.

The desktop v2 host lives in `apps/desktop/src-tauri/src/system/link`. It implements the TLS identity, pairing window, device store, WSS session, settings, text delivery, dictation control and sync record storage. Remote dictation start and cancel are idempotent by command ID and are confirmed by the desktop before the phone shows a recording state. A PIN pairing can only be checked after the TLS challenge, so the phone shows the full certificate fingerprint and asks the user to compare it with the desktop. A QR pairing checks the fingerprint carried by the code before the proof is sent. A PIN-only pairing therefore protects later sessions but cannot stop an attacker who controls the first connection and knows the PIN. Every portable sync group has a desktop projection, and desktop edits are captured into `link_sync_records`. Providers, desktop apps and agent settings are read-only on the phone. The Android client and the host are contract tested against shared vectors. The legacy plaintext TCP receiver is not used by Android.

### D9. Sync model

`SyncEngine` assigns a monotonic per-origin sequence, writes a durable queue row, and merges incoming records with the policy for the group. `history`, `chat` and `usage` are append-only. Every other group is last-writer-wins with `(updatedAt, originDeviceId)` and deletion winning an exact tie. `OfflineChangeQueue` persists every queued record to `SharedPreferences` and reloads it after a restart. A batch applies in one transaction. The phone captures profile, preferences, styles, dictionary, replacements, history, chat and usage. Providers, desktop apps and agent settings arrive read-only. Every group the Sync screen lists has a projection on the desktop. The cursor is keyed by paired desktop device ID and group, so switching desktop desktop does not skip changes.

### D10. Remote dictation state

The phone starts desktop dictation with `DictationStart`, cancels with `DictationCancel`, and does not treat either as complete until the desktop emits `DictationState` for the same `commandId`. The desktop announces `pending`, then publishes `recording`, `transcribing`, `inserting`, `done` or `error` from the overlay phase through `link_publish_dictation_state`, and publishes `cancelled` when it handles a cancel. `post_processing` is reserved by the protocol and is not emitted by this desktop build. Duplicate commands are remembered for ten minutes and do not create a second take. The desktop keeps its own microphone indicator; a phone command never starts hidden capture because the desktop still starts its visible dictation flow.

### D11. Debug preview plane and visual harness

`PreviewPlaneActivity` lives only in the debug source set. It seeds deterministic preferences, history, dictionary, replacement, chat and a paired desktop, then renders the real Compose screens for a named route and theme. `scripts/android/visual-harness.mjs` boots an emulator or uses an attached device, installs the debug APK, simulates an unplugged battery, captures every screen in light and dark, and writes PNG, UIAutomator XML and an HTML contact sheet under `artifacts/android-visual`. The harness is the Android equivalent of `apps/preview` and `scripts/verify/ui-harness.mjs`. It is engineering evidence, not a substitute for a real-device overlay, keyboard or Link session.

### D12. Release path

The existing `.github/workflows/release.yml` remains the only publisher. A new Android job builds and tests the APK, signs it from Actions secrets when they exist, verifies it with `apksigner`, writes a SHA-256 checksum, and attaches the APK to the same GitHub Release. When the signing secrets are absent, the job produces an unsigned engineering artifact and the workflow does not label it as a user-installable release.

## Consequences

- The Android app is buildable and unit tested on this branch.
- The Link client, host and sync engine are contract tested. Dictionary and replacement sync reaches the desktop `terms` table and captures desktop edits. Real-device overlay, microphone and end-to-end Link flows have not run in this environment. Desktop projection for the remaining sync groups remains deferred, and the phone UI does not offer them.
- The parity matrix names every deferred feature and the missing work.
