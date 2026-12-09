# Issue #457 acceptance review

Date: 2026-12-06

Branch: `arena/55f24d7d-mausvoice`

Review basis: current worktree after applying commit `7196d9e` (#460) in an isolated integration worktree. The original Git index tree is unchanged; the integrated commit's content is in the worktree and is not yet part of branch history.

## Architecture and provider disposition

The implementation preserves `TranscriptionSession` and batch dispatch rather than replacing the post-processing/insertion pipeline. Session creation selects dedicated provider sessions where configured; streaming adapters wait for readiness, bound pre-ready/audio buffering, normalize provider events and settle only after provider finalization. Existing batch routes remain for batch-only providers and as same-provider recovery where a corresponding route exists. The docs state that failed recovery preserves audio instead of silently switching services.

| Provider / family                              | Current documented route                                                                       | Review disposition                                                                                                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI                                         | Realtime for eligible/default Realtime models; `whisper-1` and explicit batch models use batch | Integrated; realtime final-item handling and fallback are unit tested. Real-account entitlement and provider smoke test not run.                                       |
| Gemini                                         | Gemini Live for eligible/default Live model; ordinary transcription model remains batch        | Integrated; ephemeral-token and final-turn behavior documented. Account/region entitlement not verified.                                                               |
| AssemblyAI, Deepgram, ElevenLabs, Azure Speech | Existing streaming adapters retained and audited                                               | Existing routes remain; session-specific tests pass.                                                                                                                   |
| Gladia                                         | Existing Connect streaming adapter                                                             | Existing adapter retained; finalization/recovery tests pass.                                                                                                           |
| Soniox                                         | Native realtime WebSocket                                                                      | Integrated; temporary token, bounded session duration, final-token handling and finish event covered by tests. No provider-account smoke test.                         |
| Speechmatics                                   | Native Realtime WebSocket; same-provider batch recovery                                        | Integrated; JWT/ready/audio/finalization handling and fallback covered by tests. No provider-account smoke test.                                                       |
| xAI                                            | Native STT WebSocket; same-provider batch recovery                                             | Integrated; ready, event ordering, errors and fallback covered by tests. No provider-account smoke test.                                                               |
| Speaches                                       | OpenAI Realtime-compatible session for secure/reachable endpoints; batch otherwise             | Integrated; endpoint security constraints and server-model requirement documented. No self-hosted server smoke test.                                                   |
| OpenAI-compatible                              | Batch by default; streaming only with explicit Realtime protocol configuration                 | Custom Realtime configuration added; batch compatibility is not misrepresented as live audio.                                                                          |
| Custom WebSocket                               | Configurable streaming; no automatic cross-provider batch fallback                             | Editor, persistence, validation, encrypted API key field, connection test, mapping/finalization, and protocol session added. Test proves readiness, not transcription. |
| Groq, OpenRouter                               | Batch                                                                                          | Retained; documentation says their published audio endpoints do not establish live microphone WebSocket sessions.                                                      |
| Aldea                                          | Batch                                                                                          | Not promoted to streaming because the accessible SubQ material did not verify the exact endpoint/auth/event/finalization contract.                                     |
| Local Whisper                                  | Sidecar batch; pause-chunk pretranscription may overlap capture                                | Retained and not described as true incremental inference.                                                                                                              |
| Rev AI                                         | Not integrated                                                                                 | Documented backend-minted short-lived write-token requirement is not available in this client.                                                                         |
| Google Cloud Speech-to-Text                    | Not integrated                                                                                 | Documented gRPC and service-account/OAuth requirement is unsupported by the current transport/credential path.                                                         |
| Amazon Transcribe                              | Not integrated                                                                                 | Documented SigV4 plus AWS event-stream framing is not implemented.                                                                                                     |
| Azure MAI-Transcribe-2-Streaming               | Not integrated                                                                                 | Separate preview deployment/region constraints; not interchangeable with Azure Speech SDK.                                                                             |
| Ollama, DeepSeek, Claude, Cerebras             | Not transcription providers                                                                    | Retained for their supported generative-text roles; not routed through transcription.                                                                                  |

The source of truth for protocol details, restrictions, audio formats, recovery, token handling and official API references is `apps/docs/src/content/docs/reference/providers.md`. The work does not claim unmeasured latency improvements.

## Acceptance status

### Implemented and covered by repository tests

- Eligible providers dispatch to streaming sessions by default, subject to documented model/config/transport constraints.
- Batch-only routes remain available and unsupported provider values are rejected rather than silently mapped to another service.
- Existing dictation/post-processing output path is retained; session tests cover finalization bounds, segment ordering, duplicate handling, readiness, cleanup and fallback behaviors.
- OpenAI Realtime-compatible and advanced custom WebSocket configuration are available. The Realtime session sends its configuration on socket open and guards against duplicate sends if `session.created` is observed; regression tests cover the case where the native bridge's initial server event is missed.
- Custom protocol JSON is declarative data; secrets remain in the encrypted API-key field, and token exchange is restricted to the configured HTTPS issuer.
- Provider reference documentation was updated.
- The custom streaming editor is localized through explicit FormatJS IDs across all ten shipped locale catalogs; a regression test checks descriptor/catalog coverage and prevents untranslated English fallbacks.

### Partial or not verified

- **Localization QA:** the editor now has catalog-backed copy in all ten locales and automated coverage, but the translations were not signed off by native-speaker/professional localization QA.
- **Visual/runtime:** a temporary headless Chromium run inspected light/dark frames and exercised keyboard-visible focus, expanded sections, scrolling/footer visibility, malformed JSON blocking Save, and recovery after repair. It found Accordion width reflow (audit 003, finding 6), which was fixed after approval by setting panels to `width: 100%` with `minWidth: 0`. A regression test and browser rerun confirm all expanded panels stay at the full 638px grid width in the harness, with no horizontal overflow or browser errors. The preview uses a fake Tauri bridge, so native shell/WebSocket behavior remains unverified because the shell plugin is unavailable.
- **Performance:** no controlled, instrumented batch-versus-streaming benchmark or finalization-latency measurement was run; no speedup is claimed.
- **External provider behavior:** no real credentials/provider account smoke tests were available; entitlement, quotas, region, server configuration and actual speech correctness remain unverified.
- **End-to-end lifecycle:** the transcription integration test (1) and post-processing evals (52) were skipped by suite configuration; no real desktop/WebDriver dictation flow was run.
- **Rust:** vendor Rust 1.88.0 and the offline sysroot were used. `cargo fmt --check` passed across all six Linux-formatted workspaces. Desktop and `rust_pill_shared` clippy passed with `-D warnings`; desktop `cargo test --lib` passed 991 tests (55 ignored), and `rust_pill_shared` passed 514 tests. The desktop Rust build required temporary empty sidecar path placeholders because distributable sidecar binaries are not present in the checkout; the test suite did not launch them. The GTK/WebKit runtime-dependent Rust test and the machine-dependent timing test remain ignored.

## Verification record

### Final local rerun on 2026-12-06

- `pnpm --filter desktop test:unit`: passed freshly, 483 test files and 5,708 tests; 4 Node script tests also passed. `PreviewApp.test.tsx` passed in this run (8.6 seconds), so the earlier isolated timeout was not reproduced.
- `pnpm run test`: passed (5 Turbo tasks; 5,710 desktop tests reported by the cached task, including 54 configured skips). The separately rerun desktop unit suite above was uncached and passed.
- `pnpm run lint`, `pnpm run check-types`, `pnpm run format:check`, `pnpm exec turbo run build --concurrency=1`, `pnpm run test:secret-scan`, `pnpm run test:qa-docs`, and `node --test scripts/ci/*.test.mjs`: passed. The CI Node suite passed 681 tests. The serial build reported 11 successful tasks; warnings about existing docs assets/external imports and the large desktop bundle remain.
- Focused changed-area suite: 435 tests across 32 files passed. This includes provider sessions, dispatch, API-key persistence and the custom streaming editor. The localized-message regression also passed separately.
- `cargo fmt --check --manifest-path apps/desktop/src-tauri/Cargo.toml`: passed. A fresh `cargo clippy --locked` attempt could not start because the temporary vendored `pkg-config` executable at `/tmp/sandbox-vendor/system/tools/bin/pkg-config` is absent in this resumed sandbox. Earlier recorded Clippy passed with the vendored environment. No Rust source change was made after that historical pass.
- `pnpm run skills:verify`: failed on an ignored `__pycache__` in the vendored `ui-ux-pro-max` skill and a computed-hash mismatch; six project-owned skills are unrecorded but are non-fatal in normal mode. This is unrelated to the issue diff and was left untouched.
- `pnpm gen:bindings`: attempted with the vendored Rust toolchain; Tauri's Linux resource check first required temporary empty CPU/GPU sidecar placeholders, then the generator failed while linking `libdesktop_lib.a` because the sandbox filesystem ran out of space. The placeholders were removed automatically, and no generated binding change resulted from the failed attempt.

- Repository `pnpm run check-types`: passed across the configured packages; desktop TypeScript check passed.
- Repository `pnpm run lint`: passed, including desktop Prettier, Oxlint, and UI lint.
- Repository `pnpm run test`: passed (Turbo reported 5 successful tasks). Latest desktop Vitest: 484 files passed, 2 skipped; 5,710 tests passed, 54 skipped, no failures. The transcription integration test (1) and post-processing eval tests (52) are configured as skipped.
- Current focused streaming regression tests: 17 passed across three files, including OpenAI Realtime session open-without-`session.created` behavior, OpenAI-compatible connection-test readiness, and Custom WebSocket retry/token behavior and abort propagation.
- `pnpm exec turbo run build --concurrency=1`: all 11 tasks passed. The default-concurrency root build had earlier exited 137 during simultaneous Vite builds; the serial root build completed. Non-fatal Vite warnings about externalized Node modules/dynamic imports, unresolved docs assets, and large chunks remain.
- Focused editor, API-key, translation-completeness and message-ID tests: 56 passed across five files (earlier review record); the later full test run also includes the latest worktree tests.
- Preview package typecheck/lint: passed; all 27 preview tests passed. Custom editor harness HTML and TSX module had previously returned HTTP 200.
- Provider docs package lint/type checks: passed (20 files, no diagnostics).
- `i18n:extract` and `i18n:sync`: passed. Regression checks verify all editor message IDs exist in all ten locale catalogs and the nine non-English values do not silently fall back to English.
- Staged and unstaged `git diff --check`: passed.

## Remaining work before calling Issue #457 fully accepted

1. Obtain native-speaker/professional localization review for the new translations; automated catalog coverage and no-English-fallback checks pass.
2. Complete native Tauri verification when the preview bridge supports it. Browser screenshots and interaction evidence are in ignored `.qa-artifacts/issue457-ui/`; the preview harness remains available on port 5193.
3. Verify the native Tauri shell, sidecar packaging/runtime, and actual microphone capture on a supported desktop host; Rust library tests used temporary sidecar path placeholders and do not substitute for this.
4. Run an end-to-end dictation/finalization/post-processing/text-insertion path and provider-backed smoke tests where credentials/accounts are available.
5. Measure streaming finalization latency against batch on controlled recordings and report per-provider results without extrapolating from mocks.
6. Integrate `7196d9e` into branch history only after the existing user work is safely staged/reconciled; the current worktree contains its merged content, but HEAD remains unchanged to preserve the existing index.
