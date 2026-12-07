# Mobile decisions

Each entry records a decision, the evidence, the alternatives, the impact and how to reverse it.

## 2026-12-07: Batch transcription before streaming

- Decision: the first Android provider path is a batch multipart request to an OpenAI-compatible endpoint.
- Evidence: `packages/voice-ai` providers expose both streaming and batch contracts, but each streaming contract is provider-specific. A single batch adapter gives a working path for OpenAI and compatible endpoints without pretending unsupported providers work.
- Alternatives: build five streaming adapters first, or embed a local engine.
- Impact: no interim text. A provider is selectable only when the batch shape fits.
- Reversal: add a `StreamingTranscriptionProvider` interface and per-provider adapters, then show interim text in `DictationBus`.

## 2026-12-07: Accessibility overlay instead of an IME

- Decision: use `TYPE_ACCESSIBILITY_OVERLAY` from the accessibility service.
- Evidence: the product decision forbids replacing the keyboard, and Android documents `TYPE_APPLICATION_OVERLAY` below the IME.
- Alternatives: an IME, a full-screen activity, a notification-only entry.
- Impact: the user must grant accessibility access. The app discloses the purpose first and offers a manual fallback.
- Reversal: replace `OverlayController` with an IME only if the product decision changes.

## 2026-12-07: Hold the target node, then fall back

- Decision: remember the focused node identity and a copy of the node when the control appears, refresh it at insertion time, and refuse insertion on an identity mismatch.
- Evidence: `ACTION_SET_TEXT` replaces the whole field, and the user may switch apps during a take.
- Alternatives: insert into whatever field is focused at the end, or always copy to the clipboard.
- Impact: a safe insert when the target survives, and a clear clipboard fallback when it does not.
- Reversal: remove the held node and rely on the current focus, at the cost of the safety check.

## 2026-12-07: Small spoken-command set

- Decision: support `new line`, `new paragraph` and `insert <punctuation>` only.
- Evidence: bare words such as `period` and `comma` appear in ordinary sentences. Replacing them corrupts text.
- Alternatives: a large command grammar, or model-only commands.
- Impact: predictable text. The set is documented in the parity matrix.
- Reversal: add commands only with a test that proves ordinary prose is untouched.

## 2026-12-07: Shared vectors, separate implementations

- Decision: keep the TypeScript package as the vector source and implement the codec independently in Kotlin.
- Evidence: a single generated Kotlin file would hide platform differences in number and string handling. Cross-tested vectors catch them.
- Alternatives: generate Kotlin from TypeScript, or use a binary schema such as Protobuf.
- Impact: two implementations to maintain, with a test that fails on drift.
- Reversal: generate the Kotlin codec if the vector suite becomes too costly to maintain.

## 2026-12-07: Desktop Link host is deferred

- Decision: ship the Android client and the shared contract, and do not claim an end-to-end Link or sync result.
- Evidence: `apps/desktop/src-tauri/src/system` has no Link v2 host, and adding TLS, WebSocket, mDNS, pairing, device storage, migrations and desktop UI is a separate vertical slice.
- Alternatives: a partial host that accepts plaintext, or a host that trusts the phone's claimed scopes. Both weaken the security boundary.
- Impact: the acceptance criteria for phone-to-desktop delivery and bidirectional sync remain unmet.
- Reversal: implement `system/link` with `tokio-rustls`, `tokio-tungstenite`, `rcgen`, `mdns-sd`, device storage and typed command handlers, then run the end-to-end suite.

## 2026-12-07: Local consent for incoming desktop actions

- Decision: the phone owner enables desktop text delivery and settings access in the Link screen. Both default to off. Remote dictation start stays denied.
- Evidence: `CommandAuthorization` covers scopes the desktop grants the phone. It cannot describe what the phone grants the desktop, so reusing it for incoming commands would invert the trust direction.
- Alternatives: trust the desktop's claimed capabilities, or gate every incoming action behind the pairing alone.
- Impact: a paired but compromised desktop cannot insert text or change settings until the user opts in. Sync follows the existing sync switch.
- Reversal: remove `RemoteControlPolicy` only if the protocol grows a signed desktop-capability grant that the phone can verify.
