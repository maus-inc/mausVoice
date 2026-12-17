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

## 2026-12-07: Desktop Link host, corrected after implementation

- Decision: the desktop now hosts Link v2 in `apps/desktop/src-tauri/src/system/link`, with pinned TLS, per-device credentials, typed sessions, mDNS, settings, text delivery, dictation control and sync record storage. Dictionary and replacement records are projected into `terms`, and desktop term edits are captured into `link_sync_records`. The other sync groups remain record storage only.
- Evidence: `system/link/{server,tls,pairing,store,ws,mdns,protocol}.rs` and `102_link_v2_host.sql` are present, and `cargo test --lib system::link::` passes with projection, tombstone, stale-push, capture and backfill tests. The earlier entry below this one said no host existed. That was true when written and is no longer true.
- Alternatives: keep the client-only slice, or project every sync group into desktop tables at once. The second option needs per-group schema mapping and desktop change capture for history, chat, usage, styles, providers and preferences.
- Impact: phone-to-desktop text delivery, remote dictation start and cancel, settings reads and writes, pairing, rename and revocation are implemented. Dictionary and replacement sync is bidirectional at the record and table layers, but has not run end to end against a device. Agent control and the other application-data groups remain incomplete, so the issue is not release-complete.
- Reversal: delete `system/link` and the `LinkHostSection` surface, or complete projection and desktop change capture for the remaining groups.

## 2026-12-07: Local consent for incoming desktop actions

- Decision: the phone owner enables desktop text delivery and settings access in the Link screen. Both default to off.
- Evidence: `CommandAuthorization` covers scopes the desktop grants the phone. It cannot describe what the phone grants the desktop, so reusing it for incoming commands would invert the trust direction.
- Alternatives: trust the desktop's claimed capabilities, or gate every incoming action behind the pairing alone.
- Impact: a paired but compromised desktop cannot insert text or change settings until the user opts in. Sync follows the existing sync switch.
- Reversal: remove `RemoteControlPolicy` only if the protocol grows a signed desktop-capability grant that the phone can verify.

## 2026-12-09: Android visual system follows the desktop brand

- Decision: Compose uses warm cream and onyx surfaces, Satoshi for product text, and TAN Paradiso for the wordmark, onboarding headlines and screen titles. Spacing, radius and control sizing come from the shared `MvSpacing`, `MvShapes` and component tokens rather than Compose defaults.
- Evidence: the desktop design uses the same palette, hairlines and display face. The Android screenshots at `artifacts/android-redesign` show both themes, and the onboarding pager, permission rows, Link panel and Settings controls read as one system.
- Alternatives: Material 3 dynamic colour, a separate Android-only type scale, or a WebView shell. Dynamic colour would break brand contrast and the desktop match.
- Impact: the Android app ships a display face it previously did not bundle. TAN Paradiso is WOFF2 in the shared package, so the Android resource is a TTF conversion of the same Regular style.
- Reversal: switch `MvTypography` back to Satoshi and delete the TTF. The layouts do not depend on the display face.

## 2026-12-09: Polish pass on the Android surfaces

- Decision: the Writing styles screen saves from the top bar, every preset shows a radio affordance, empty states center in the remaining content area, and Settings uses the "System" eyebrow so the "App" section label stays unique.
- Evidence: the screen captures show the old Save button below the fold on a 1080x2280 phone, five preset rows with no selection affordance, and empty states pinned to the top of a mostly empty column. The new captures show Save beside the title, a radio circle on every preset, centered History and Chat empty states, and a single "SYSTEM" eyebrow above "Settings".
- Alternatives: keep the bottom Save button and reduce the prompt height, use a chevron on the preset rows, or leave the empty states top-aligned. The bottom button still needs a scroll on smaller screens, a chevron implies navigation rather than selection, and a top-aligned empty state leaves a larger void than the centered one.
- Impact: the primary action is reachable without scrolling, the preset list reads as a single-choice control, and the empty screens balance their content. No persisted state or navigation changed.
- Reversal: move the Save action back into the scrolling column, replace the radio icons with a check shown only for the active preset, and remove the center alignment wrappers in `HistoryScreen.kt` and `ChatScreen.kt`.

## 2026-12-11: Every portable sync group is projected, and the batch-only gap is closed

- Decision: the phone captures profile, preferences, styles, dictionary, replacements, history, chat and usage. Providers, desktop apps and agent settings arrive read-only from the desktop. Azure OpenAI uses a deployment-aware adapter, Gladia uses a live PCM session with a batch fallback, retained audio can be transcribed again, and `PreviewScreenshotTest` renders the Compose surfaces with Robolectric.
- Evidence: the sync completion pass landed as `77639d20` with migration 104, `system/link/projection.rs`, the phone stores and projectors, and the Sync screen listing every group. `docs/mobile/verification.md` records the `cargo test --lib system::link::` and Android test runs. The parity matrix now counts 14 PORT, 17 ADAPT, 2 DESKTOP_ONLY, 1 EXCLUDED and 2 DEFERRED rows.
- Alternatives: keep dictionary and replacement sync only, or defer streaming and Azure OpenAI to a later release. The first leaves the issue's full-sync requirement unmet. The second leaves two provider rows permanently deferred without a technical blocker.
- Impact: the earlier entry that said the other groups remain record storage only is superseded. Agent tool execution and arbitrary desktop app control still stay desktop-only. Local on-device transcription and model downloads remain deferred because the Android build has no NDK or engine.
- Reversal: remove the projection call sites and the phone capture calls, and restore the two provider rows to DEFERRED. The protocol and database tables can stay in place.

## 2026-12-12: One section rhythm across every Android screen

- Decision: `MvSection` is the only section wrapper. It renders a 17 sp title, an optional action or trailing slot, and its content with 8 dp between the title and the card. Screen roots keep 28 dp between sections through `MvScreen`, Home uses the same 28 dp token, and the old `MvSectionHeader` and `MvSectionLabel` wrappers are removed. Selection controls keep a 48 dp touch target.
- Evidence: Settings mixed bare section labels with 16 dp and 32 dp gaps, so the title-to-card distance changed on every screen. The 33 preview screenshot tests render every screen in light and dark at 360 dp and the wide variants at 800 dp. The final Settings, Home, History, Link, Dictionary, Provider, Styles, Permissions, Sync and Diagnostics captures show one title style and one gap.
- Alternatives: keep the two label wrappers and document which screen uses which, or add a theme-level section token while leaving ad hoc wrappers in place. Both keep the hierarchy inconsistent because the wrapper, not the theme, owns the title size and gap.
- Impact: every current screen uses the shared wrapper, and a new screen gets the same hierarchy by using it. Home and the scrolling screens share the 28 dp rhythm. The change is layout only, with no persisted state or navigation change.
- Reversal: restore `MvSectionHeader` and `MvSectionLabel`, move their call sites back, and return `MvSection` callers to bare labels and `MvGroup` blocks.
