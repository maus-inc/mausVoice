# Mobile verification record

Recorded 2026-12-08 on Linux x86-64 at head `4f472f8`, based on `arena/0.1.6-consolidation` at `a091a1d`. Commands ran from the repository root unless a path is shown.

## Passed

| Check | Command | Result |
| --- | --- | --- |
| Frozen install | `CHROMEDRIVER_SKIP_DOWNLOAD=true pnpm install --frozen-lockfile` | Lockfile up to date |
| Root lint | `pnpm run lint` | 4 tasks passed |
| Type check | `pnpm run check-types` | 10 tasks passed, docs 0 errors |
| Build | `pnpm run build` | 12 tasks passed |
| Format | `pnpm run format:check` | All matched files formatted |
| Desktop tests | `pnpm --filter desktop test` | 5541 passed, 54 skipped, one `PreviewApp.test.tsx` timeout under full-suite load. The same test passed alone in under 5 seconds |
| Package tests | `pnpm run test` | mobile-link 17, voice-ai 555, agent 24, preview 26 passed |
| Android unit tests | `cd apps/android && ./gradlew --no-daemon testDebugUnitTest` | 47 tests, 0 failures |
| Android lint | `cd apps/android && ./gradlew --no-daemon :app:lintDebug` | 0 errors, 41 warnings |
| Android APK | `cd apps/android && ./gradlew --no-daemon :app:assembleDebug` | `app-debug.apk`, 20 MB |
| Desktop Rust lib | `cargo test --locked --lib` | 1011 passed, 55 ignored |
| Link host tests | `cargo test --lib system::link::` | 21 passed |
| Rust clippy | `cargo clippy --locked -- -D warnings` | No warnings in this crate |
| Rust format | `cargo fmt --check` | Clean |
| Skills | `pnpm run skills:verify` | 54 locked skills verified |
| Secret scan | `pnpm run test:secret-scan` | Offline and live phases passed |
| CI guards | `node --test scripts/ci/*.test.mjs` | 631 passed |

The debug APK was inspected with `aapt2 dump badging`. It declares `com.mausvoice.mobile.debug`, version `0.1.0-debug`, and no `android.service.inputmethod` component. The SHA-256 of the inspected build was `eb5fee05252c8277c28d205d1a5103034b60089485277fbd0be88b35659a71ab`.

## Not run

| Check | Reason |
| --- | --- |
| Install and launch on a physical phone | No physical Android device is attached. The debug APK installed and launched on the API 30 (Android 11) emulator. Android 12 to 17 were not run. |
| Accessibility overlay above a third-party keyboard | Needs a physical device with a third-party keyboard. The emulator has no keyboard stack to layer over. |
| Pairing and sync against a running desktop | Needs a desktop build and two devices on one LAN. |
| Release workflow | The workflow only runs on `refs/heads/main` and needs signing secrets. |

`pnpm gen:bindings` ran on `f56398ee` against the vendored sysroot with `LIBRARY_PATH` pointing at the vendored `libunistring`. It added `history.write`, `chat.manage` and `usage.write` to the generated `LinkCapability` union, and the committed file matches the Rust enum.

The full `pnpm run test` pass reported one timeout in `PreviewApp.test.tsx` under load. It passed alone in under 5 seconds, and CI `Desktop TS Unit Tests` passed on the same head.

## 2026-12-08: Desktop dictionary and replacement sync

Ran at `b45fef6c` on Linux x86-64. The desktop Link store now projects `dictionary` and `replacements` records into `terms`, captures desktop term edits into `link_sync_records`, and backfills existing terms when the host starts.

| Check | Command | Result |
| --- | --- | --- |
| Link host tests | `cargo test --locked --lib system::link::` | 28 passed, 0 failed |
| Desktop Rust lib | `CARGO_BUILD_JOBS=1 cargo test --locked --lib` | 1018 passed, 55 ignored |
| Rust clippy | `cargo clippy --locked -- -D warnings` | Clean |
| Rust format | `cargo fmt --check` | Clean |

The Link tests cover dictionary and replacement projection, term tombstones, rejection of invalid term payloads, a stale push that must not overwrite the newer projection, desktop capture, backfill, deletion tombstones, and capture before Link has an identity.

Not run in this slice: Android unit tests, an install on a phone, and an end-to-end sync between the desktop host and a device.

## 2026-12-09: Android visual redesign

Ran on Linux x86-64 against code head `92dc829` (this record lands in the following docs-only commit). The base stayed at `7196d9e22c9c7d011f2f823a972d68ffe6a4971e`.

| Check | Command | Result |
| --- | --- | --- |
| Frozen install | `CHROMEDRIVER_SKIP_DOWNLOAD=true pnpm install --frozen-lockfile` | Lockfile up to date, 2.3s |
| Root lint | `pnpm run lint` | 4 tasks passed, desktop UI lint ok |
| Type check | `pnpm run check-types` | 10 tasks passed, docs 0 errors |
| Build | `pnpm run build` | 12 tasks passed |
| Format | `pnpm run format:check` | All matched files formatted |
| Desktop tests | `pnpm run test` | 5568 passed, 54 skipped, one `PreviewApp.test.tsx` timeout under full-suite load. The file passed alone in 8.3s |
| Package tests | same run | voice-ai 555, agent 24, mobile-link 19, preview 27 passed |
| Android unit tests | `./gradlew --no-daemon :app:testDebugUnitTest` | 53 tests, 0 failures, 0 errors, 0 skipped in 14 XML files |
| Android lint | `./gradlew --no-daemon :app:lintDebug` | 0 errors, 44 warnings, 1 information |
| Android APK | `./gradlew --no-daemon :app:assembleDebug` | 21 MB, SHA-256 `c307e8f94af633b687e840192bb99e019a76cf2dadc940a17757164ca9d8fe3c` |
| APK identity | `aapt2 dump badging app-debug.apk` | `com.mausvoice.mobile.debug`, version `0.1.0-debug`, label `mausVoice`, no input method component |
| Emulator install and launch | `visual-harness.mjs install --serial emulator-5554` | Installed and opened on the API 30 (Android 11) emulator |
| Accessibility tree | `uiautomator dump` on Home | `content-desc="Desktop link, Not linked"` and `content-desc="Start dictation"` are present |
| Visual captures | `visual-harness.mjs capture --themes light,dark` | 22 screenshots, 11 screens in both themes, 4.0 MB under the ignored `artifacts/android-redesign` |
| Skills | `pnpm run skills:verify` | 54 locked skills verified, 6 unrecorded |
| Secret scan | `pnpm run test:secret-scan` | Offline and live phases passed |
| CI guards | `node --test scripts/ci/*.test.mjs` | 682 passed |
| Changed-code audit | `pnpm run fallow:audit --base 7196d9e22c9c` | Exit 0. One inherited `DictationSideEffects` complexity warning got worse and remains non-blocking |

The visual harness opened every screen in light and dark. Review confirmed the TAN Paradiso titles, Satoshi body text, warm cream and onyx panels, hairline borders, pill filters, 48dp section actions and a Desktop destination in the bottom bar. The Light and dark Home, History, Settings, Link, Chat, Sync, Provider, Permissions and three onboarding steps were inspected. The History filters keep their 36dp visual while the wrapper supplies a 48dp touch target. Settings shows the version once, in the profile card. The Home status pill and Start dictation control expose their accessibility descriptions in the emulator tree.

The 22 captures are ignored build artifacts. Nine representative frames were pinned at commit `92dc829` for the pull request and removed from the tree in the following commit.

Still not run: a physical Redmi 15C or Android 17 device, overlay layering above Gboard and one other keyboard, microphone capture and permission denial on a device, Android-to-desktop pairing and sync on one LAN, instrumentation tests, and a signed release APK. The release workflow and keystore secrets remain unverified here.

## 2026-12-09: Android Phase 2 polish and provider gating

Ran on Linux x86-64 against merge head `09c0b527`. The branch merged base tip `dc7cbb3c` before these runs. This record lands in the following docs-only commit.

| Check | Command | Result |
| --- | --- | --- |
| Frozen install | `CHROMEDRIVER_SKIP_DOWNLOAD=true pnpm install --frozen-lockfile` | Lockfile up to date, 2.5s |
| Root lint | `pnpm run lint` | 4 tasks passed, desktop UI lint ok |
| Type check | `pnpm run check-types` | 10 tasks passed, docs 0 errors |
| Build | `pnpm run build` | 12 tasks passed |
| Format | `pnpm run format:check` | All matched files formatted |
| Root tests | `pnpm run test` | desktop 5581 passed, 54 skipped; mobile-link 19, voice-ai 555, agent 24, preview 27 passed |
| Android unit tests | `./gradlew --no-daemon :app:testDebugUnitTest` | 66 tests, 0 failures, 0 errors, 0 skipped in 15 XML files |
| Android lint | `./gradlew --no-daemon :app:lintDebug` | 0 errors, 44 warnings, 1 information |
| Android APK | `./gradlew --no-daemon :app:assembleDebug` | 21 MB, SHA-256 `cb9b1fdaf2b966e69d5dcd9a544c7ae28a3fb0975368616557bd66e458ff3871` |
| APK identity | `aapt2 dump badging app-debug.apk` | `com.mausvoice.mobile.debug`, version `0.1.0-debug`, minSdk 26, targetSdk 35, no input method component |
| Visual captures | emulator capture across 14 screens in light and dark | 28 screenshots on API 30 (Android 11) under the ignored `artifacts/android-redesign` |
| Release scripts | `node --test scripts/ci/release-notes.test.mjs scripts/ci/release-body.test.mjs scripts/ci/verify-release-artifacts.test.mjs` | 18 passed |
| Skills | `pnpm run skills:verify` | 54 locked skills verified, 6 unrecorded |
| Secret scan | `pnpm run test:secret-scan` | Offline phases passed, live phase skipped because gitleaks is absent |
| CI guards | `node --test scripts/ci/*.test.mjs` | 748 passed |
| Changed-code audit | `pnpm run fallow:audit --base dc7cbb3c` | Exit 0; 16 inherited complexity warnings, none introduced by this pass |

The polish pass changed the launcher and splash foreground to the wordmark, inverted the selected provider chip to a primary fill, added URL and model validation before provider save, disabled the style rewrite for providers without a chat endpoint, and labelled the Azure language field. It also raised placeholder contrast, added a dark raised surface for selected segments, and updated the Android user page so Link v2, seven providers and the remaining sync gaps match the code.

The captures cover onboarding, permissions, Home with recent history, Home with the setup checklist, Link, Chat, Sync, Styles, Dictionary, Provider, Settings, Diagnostics and Gallery in both themes. The API 30 emulator tree exposed `content-desc="Desktop link, Not linked"` and `content-desc="Start dictation"` on Home.

Not run: Rust format, clippy and lib tests because this sandbox has no Rust toolchain; desktop integration tests; Android 12 to 17 and a physical Redmi 15C device; overlay layering above a third-party keyboard; microphone capture and permission denial on a device; LAN Link pairing between the phone and a desktop; instrumentation tests; and a signed release APK. The release workflow now builds an unsigned engineering APK when signing secrets are absent and removes it from the public release.

## 2026-12-09: Android Phase 2 final polish

Ran on Linux x86-64 against Android code head `1537ca21` and desktop code head `3d0de7e5` (this record lands in the following docs-only commit). The Android tree is unchanged between those commits. The branch merged base tip `dc7cbb3c` before these runs, so the head contains the base.

| Check | Command | Result |
| --- | --- | --- |
| Frozen install | `CHROMEDRIVER_SKIP_DOWNLOAD=true pnpm install --frozen-lockfile` | Lockfile up to date, 2.4s |
| Root lint | `pnpm run lint` | 4 tasks passed, desktop UI lint ok |
| Type check | `pnpm run check-types` | 10 tasks passed, docs 0 errors |
| Build | `pnpm run build` | 12 tasks passed |
| Format | `pnpm run format:check` | All matched files formatted |
| Root tests | `pnpm run test` | desktop 5581 passed, 54 skipped; mobile-link 19, voice-ai 555, agent 24, preview 27 passed |
| Android unit tests | `./gradlew :app:testDebugUnitTest` | 66 tests, 0 failures, 0 errors, 0 skipped in 15 XML files |
| Android lint | `./gradlew :app:lintDebug` | 0 errors, 44 warnings, 0 fatal |
| Android APK | `./gradlew :app:assembleDebug` | 20 MB, SHA-256 `ac3850ecff0b06e379733fa2c620d22f2b46de3f056d9030520db5a240d55121` |
| APK identity | `aapt2 dump badging app-debug.apk` | `com.mausvoice.mobile.debug`, version `0.1.0-debug`, minSdk 26, targetSdk 35, no input method component |
| Visual captures | `visual-harness.mjs capture --themes light,dark` | 26 screenshots, 13 screens in both themes, on the API 30 (Android 11) emulator under the ignored `artifacts/android-visual` |
| Skills | `pnpm run skills:verify` | 54 locked skills verified, 6 unrecorded |
| Secret scan | `pnpm run test:secret-scan` | Offline phases passed, live phase skipped because gitleaks is absent |
| CI guards | `node --test scripts/ci/*.test.mjs` | 748 passed |

This pass moved the last Save action into the Writing styles top bar, gave every preset a visible radio control, and centred the History, Chat and Dictionary empty states in the content area. Settings now uses a single `SYSTEM` eyebrow so `APP` remains unique. The prompt and History search fields take the page container colour, so the floating label blends with its surface instead of showing a white chip on cream. The record pulse runs only while a take is active. The debug preview gallery now respects the status bar inset, so its title no longer sits under the clock.

Both themes were inspected across onboarding, Home, History, Settings, Provider, Writing styles, Dictionary, Permissions, Link, Sync, Chat, Diagnostics and Gallery. The review confirmed selected pills invert to a primary fill in dark, the bottom bar keeps a visible selected indicator in both themes, the label and border contrast survives the cream and onyx backgrounds, and the sparse screens keep one clear primary action. The APK on the emulator is the same SHA-256 listed above.

Still not run: a physical Redmi 15C or Android 17 device, overlay layering above Gboard and a second keyboard, microphone capture and permission denial on a device, Android-to-desktop pairing and sync on one LAN, instrumentation tests, and a signed release APK. This sandbox has no `cargo`, so the Rust proof is the branch-push job on `57cf9ad0`, not a local run. A desktop Sonar pass then found two nested ternaries and two async functions without `await` in `apps/desktop/src/components/root/DictationSideEffects.tsx`. The overlay phase mapping moved to a switch helper and the cancel callbacks return their promises directly. Desktop typecheck, lint and the 5581-test suite passed again on `7b957168`. The branch-push Rust job then caught the Link store test still including `102_link_v2_host.sql` after the base merge moved the migration to 103. The test now uses `crate::db::LINK_V2_HOST_MIGRATION_SQL`, and the desktop Rust and Windows-gated jobs passed on `57cf9ad0`. The visual harness cannot show the record pulse animation, so the motion was not recorded. The gate that limits the animation to active takes is covered by compilation and the unit suite only.

## 2026-12-10: Base merge and final gates

The base branch moved from `dc7cbb3c` to `62601506` after the Phase 2 runs. The branch merged that tip in merge commit `29a27a77`, then reran the root gates on the merged tree. The Android tree is unchanged between `1537ca21` and this head, with `git diff --stat 1537ca21..HEAD -- apps/android` returning no lines, so the 66 Android tests, lint run and APK hash above remain the Android proof.

| Check | Command | Result |
| --- | --- | --- |
| Frozen install | `CHROMEDRIVER_SKIP_DOWNLOAD=true pnpm install --frozen-lockfile` | Lockfile up to date, 2.1s |
| Root lint | `pnpm run lint` | 4 tasks passed |
| Type check | `pnpm run check-types` | 10 tasks passed, docs 0 errors |
| Build | `pnpm run build` | 12 tasks passed |
| Root tests | `pnpm run test` | desktop 5637 passed, 54 skipped; mobile-link, voice-ai, agent and preview passed |
| Format | `pnpm run format:check` | All matched files formatted |
| Skills | `pnpm run skills:verify` | 54 locked skills verified, 6 unrecorded |
| Secret scan | `pnpm run test:secret-scan` | Offline phases passed, live phase skipped because gitleaks is absent |
| CI guards | `node --test scripts/ci/*.test.mjs` | 748 passed |

The first desktop suite run timed out in `src/preview/PreviewApp.test.tsx` after 20s under full-suite load. The test passed alone in 7.47s, and the desktop suite rerun passed with 5637 tests and 54 skipped. This is the known load-sensitive test recorded in the earlier sections, not a regression from the merge.

This sandbox has no `cargo`, so the Rust proof is the branch-push job on the merged head. The merge brought one desktop commit, `desktop: wait for saved shortcuts before showing the dashboard (#459)`, which touched the desktop startup path, preview runtime, keyboard utilities, i18n catalogs and generated bindings. The Link bindings and the Android sources were not changed by that commit.

## 2026-12-12: Android Phase 2 final polish and dictation hardening

Ran on Linux x86-64 against code head `c983b1591ab35f480ac73f086c0da108354c3e63`, based on `arena/0.1.6-consolidation` at `5efdb22f68567368fba7ff389efd6caf716ac79d`. This record lands in the following docs commit. `pnpm` and `cargo` are absent from this sandbox, so the root JavaScript and Rust gates were not run here.

| Check | Command | Result |
| --- | --- | --- |
| Android unit tests | `cd apps/android && ./gradlew :app:testDebugUnitTest` | 123 tests, 0 failures, 0 errors, 0 skipped in 22 XML files |
| Android lint | `cd apps/android && ./gradlew :app:lintDebug` | BUILD SUCCESSFUL, 0 errors, 42 warnings from the generated report |
| Android release APK | `cd apps/android && ./gradlew :app:assembleRelease` | `app-release-unsigned.apk`, 14 MB, SHA-256 `fc5eeb59139de93ad9b55b8d070c3383c776381801c8b8553f07d992928ab6b3` |
| APK manifest | `aapt2 dump xmltree app-release-unsigned.apk --file AndroidManifest.xml` | Main activity exported, `DictationLaunchActivity` not exported, accessibility service exported only with `android.permission.BIND_ACCESSIBILITY_SERVICE`, no input method service |
| Docs format | `node_modules/.bin/prettier --check apps/android/README.md apps/docs/src/content/docs/mobile/index.md docs/mobile/*.md` | All matched files use Prettier code style |
| Visual captures | `:app:testDebugUnitTest --tests '*PreviewScreenshotTest*'` | 23 rendered PNGs in light and dark, including narrow and wide layouts, under the system temp directory |

The pass finished the desktop-derived shell with a phone bottom strip and a 600 dp navigation rail, rebuilt Home, History, Settings, Provider, Styles, Dictionary, Permissions, Link, Sync, Chat, Diagnostics and onboarding, and inspected both themes. The selected provider field is a dropdown, provider URLs reject cleartext outside `127.0.0.1` and `localhost`, retained audio is transcribed again only from app-private storage, and the history undo window keeps its audio until the user dismisses the snackbar. A startup prune removes orphaned retained audio.

The test suite added `HistoryAudioTest` for undo retention and orphan cleanup, `ManifestSecurityTest` for the foreground launch activity and accessibility bind permission, `ProviderCatalogTest` for the cleartext policy, `GladiaProviderTest` for live and batch Gladia, `RetranscriptionTest` for retained audio and path confinement, and `PreferencesSyncTest` for synced style state.

Not run here: root install, lint, type check, build, package tests, skills and secret scan because `pnpm` is absent; Rust format, clippy and Link host tests because `cargo` is absent; a physical Redmi 15C or Android 17 device; overlay layering above Gboard; real microphone and permission denial; LAN pairing and sync; instrumentation tests; and a signed release. The release workflow remains unverified without the four Android signing secrets.

## 2026-12-12: Signed release path and merged-head CI

Ran on Linux x86-64 against code head `1c79f25674bb6d37a87387f6bc9f2294877f03b1`, based on `arena/0.1.6-consolidation` at `6cdeb69dfa4748c6c2d5da8f698f3c5c8299a6cb`. This record lands in the following documentation commit.

A throwaway RSA keystore was generated under `/tmp`, never committed, and passed through `MAUSVOICE_ANDROID_SIGNING_PROPERTIES` to prove the release-signing path. The result was a signed `app-release.apk`, 14,100,206 bytes, SHA-256 `704dc61fd86ae2e132c1f0e3464cd5884091bfef78d12c11e1bc02fcdb8ea90f`. `apksigner verify` reported `CN=Android Test, OU=QA, O=maus, L=Test, ST=Test, C=US` with certificate SHA-256 `e13384b7ebb7178e1725d134d8b12de6a39324e7dc0e965346651f2730425b7f`. `aapt2 dump badging` reported `com.mausvoice.mobile` version `0.1.6` (code 106), `targetSdkVersion 35`. The test keystore and its properties file were deleted after verification. The repository secret list contains no `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` or `ANDROID_KEY_PASSWORD`, so the production signature and public release remain blocked.

The Android unit suite reported 123 tests, 0 failures, 0 errors and 0 skipped across 22 XML files. Lint reported 0 errors. `./gradlew :app:dependencies --configuration debugUnitTestRuntimeClasspath` resolved `org.bouncycastle:bcprov-jdk18on:1.78.1 -> 1.80.2`, which clears GHSA-574f-3g2m-x479.

The pull request CI on `1c79f256` passed every required check, including both Android jobs, all five `Build Desktop` legs, Linux, Windows and macOS lint, TS and Rust unit tests, integration tests, docs, Fallow, Prettier, Gitleaks, SonarCloud, Socket, Dependency Review and all three Rust transcription jobs. The pull request had 0 unresolved review threads and reported `CLEAN` and `MERGEABLE` while still a draft.

Not run in this record: a physical Redmi 15C or Android 17 device, overlay layering above Gboard or a second keyboard, real microphone capture and permission denial, LAN pairing and sync between Android and desktop, and instrumentation tests. Production signing secrets are absent, so no public release was published.

## 2026-12-12: Final base merge

The base moved from `6cdeb69d` to `a531e99e`, which changes CI workflow security checks, gitleaks policy and release-tag verification. The branch merged it as `d0d4c438`. No Android source changed in that base commit, so the 123-test suite, lint result and signed-release-path proof from `1c79f256` still describe the same Android tree.

`node --test scripts/ci/*.test.mjs` passed 789 tests, 107 suites, 0 failures after the merge. The base's workflow changes were reviewed against the Android and Link jobs; none of them alter the Android build, signing or Link transport.

## 2026-12-12: Android layout hierarchy and spacing pass

Ran on Linux x86-64 against Android code head `d1da5c0c`. This record lands in the following docs commit. The branch is based on `arena/0.1.6-consolidation`.

| Check | Command | Result |
| --- | --- | --- |
| Android unit tests | `cd apps/android && ./gradlew :app:testDebugUnitTest :app:lintDebug` | 133 tests, 0 failures, 0 errors, 0 skipped across 22 XML suites |
| Android lint | same run | BUILD SUCCESSFUL, 0 errors in the debug report |
| Android APK | `cd apps/android && ./gradlew :app:assembleDebug -PmausvoiceVersionName=0.1.0-ci -PmausvoiceVersionCode=1` | 20 MB, SHA-256 `e11cf8a7187e217af8d2dc5053de8dc0f57a23ec51ee3aa0f0c34d66d4d6c7d3` |
| APK identity | `aapt2 dump badging app-debug.apk` | `com.mausvoice.mobile.debug`, version `0.1.0-ci-debug`, target SDK 35, no input method component |
| Preview captures | `:app:testDebugUnitTest --tests '*PreviewScreenshotTest*'` | 33 PNGs across phone and wide widths in light and dark |
| Docs format | `node_modules/.bin/prettier --check apps/android/README.md docs/mobile/decisions.md` | All matched files use Prettier code style |

The pass moved every screen to `MvSection`, which owns the 17 sp title and the 8 dp title-to-card gap. Screen roots keep 28 dp between sections through `MvScreen`, and Home now uses the same 28 dp token. `MvSectionHeader` and `MvSectionLabel` are removed. The segmented control keeps a 48 dp touch target, and `MvTextButton` accepts the zero content padding that the Link certificate action already passed.

Captures were inspected for Home, History, Settings, Link, Chat, Sync, Onboarding, Permissions, Diagnostics, Dictionary, Provider and Styles in both themes, plus the wide onboarding steps. The Settings, History and Link captures show one title style and one section gap. Home shows the setup checklist and recent history on one rhythm. Chat keeps the list anchored to the composer, with the last bubble above the input rather than under it.

Not run here: root JavaScript and Rust gates, because this diff touches no TypeScript, Rust or workflow file. The Android jobs in `build-android.yml` run `testDebugUnitTest`, `lintDebug` and `assembleDebug`, and those three commands ran here. A physical device, overlay layering above a third-party keyboard, real microphone capture, LAN pairing and a signed release remain unverified. Production signing secrets are still absent.

## 2026-12-14: Final review head and CI evidence

Ran on Linux x86-64 against `faf99e2300ce115c0189157abd61df8530bb8a84`, based on `arena/0.1.6-consolidation` at `07b21007d3e6be8e1a200f528c04d86e7898ef27`. The head contains the review hardening, the boundary decision record and the backfill refactor that clears the Sonar complexity finding.

| Check | Command | Result |
| --- | --- | --- |
| Rust format | `cargo fmt --check` in `apps/desktop/src-tauri` | pass |
| Rust check | `cargo check --lib` | pass |
| Rust lint | `cargo clippy --locked -- -D warnings` | pass |
| Backfill test | `cargo test --locked --lib backfill_exports_existing_rows` | 1 passed, 0 failed |
| Android unit tests and lint | CI job `Android unit tests and lint` on `faf99e23` | pass |
| Android APK build | CI job `Build Android APK` on `faf99e23` | pass |
| CI guard tests | `node --test scripts/ci/*.test.mjs` | 797 passed, 0 failed |

The final check suite on `faf99e23` reports 36 success, 5 skipped, 1 neutral and 2 cancelled duplicate runs, with 0 failures and 0 pending jobs. SonarCloud reports 0 new issues and no annotations. Kilo reports 0 issues, 0 warnings and 0 suggestions. The pull request has 0 unresolved review threads.

The APK artifact `mausvoice-android` from run 49270519073 is 20,034,843 bytes as uploaded. The unpacked `app-debug.apk` is 20,785,961 bytes with SHA-256 `afafd6697e9aa09ecb604aa4bace3ccc8dc15dbadb34d85b84adea294bcd9566`, matching the workflow checksum file. It is the debug variant, package `com.mausvoice.mobile.debug`, version name `0.1.0-ci-debug`, version code 54, target SDK 35, with no input method service. The repository has no `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` or `ANDROID_KEY_PASSWORD`, so the production signature remains unverified and no public release was published.

Not run: a physical Redmi 15C or Android 17 device, overlay layering above Gboard or a second keyboard, real microphone capture and permission denial, LAN pairing and sync between Android and desktop, and instrumentation tests.

## 2026-12-14: CodeAnt review round

Ran on Linux x86-64 against `fc0569ea`, based on `arena/0.1.6-consolidation` at `07b21007d3e6be8e1a200f528c04d86e7898ef27`. CodeAnt reviewed the 176-file pull request after the explicit `@codeant-ai : review` request and posted eight findings.

| Finding | Disposition |
| --- | --- |
| `ChatStore` evicted records past 500, contrary to the no-eviction contract | Fixed. Removed the count cap from local capture and sync upsert, and added `ChatStoreTest` with 501 local and 501 synced messages. |
| `ChatStore.clear()` tombstoned only retained messages | Fixed by the same root cause. Every local message is retained, so clear now tombstones the full set. |
| Settings kept stale name and bio when sync updated the profile | Fixed. The fields are keyed on the synced values, so an external update replaces the editor state. |
| A saved custom style did not become the selected tone | Fixed. The save path selects the returned custom tone before persisting the dictation preferences. |
| A negative `AudioRecord.read` left the microphone active | Fixed. The capture thread stops the recorder before it exits. |
| `stop()` snapshotted PCM while the capture thread could still write | Fixed. `stop()` stops the recorder first, joins the worker, releases the recorder, and snapshots the synchronized buffer only after the worker exits. A worker that will not exit returns a failure instead of a partial WAV. |
| The visual harness ignored `ANDROID_SERIAL` | Fixed. The harness now prefers the explicit serial or the environment value and rejects a serial that is not attached. |
| A whitespace-only rewrite replaced a usable transcript with blank text | Fixed. `TranscriptPipeline` keeps the raw transcript and reports the fallback, and `TranscriptPipelineTest` covers it. |
| Empty `company` or `title` did not clear the desktop value | Not applicable. The phone Settings screen has no company or title field, and `profile_projection_preserves_untouched_fields` asserts that empty unowned fields preserve the desktop value. The thread records the evidence and stays open for the maintainer. |

| Check | Command | Result |
| --- | --- | --- |
| Android unit tests | `cd apps/android && ./gradlew :app:testDebugUnitTest :app:lintDebug` | 138 tests, 0 failures, 0 skipped across 24 XML suites |
| Android lint | same run | BUILD SUCCESSFUL, 0 errors |
| Chat retention regression | `ChatStoreTest` | 2 tests, 0 failures |
| Blank rewrite regression | `TranscriptPipelineTest` | 1 test, 0 failures |
| Harness syntax | `node --check scripts/android/visual-harness.mjs` | pass |
| Harness format | `node_modules/.bin/prettier --check scripts/android/visual-harness.mjs` | pass |

CodeRabbit did not review this pull request. Its response was `Review skipped: 176 files exceed the limit of 150.` The repository `AGENTS.md` requests CodeRabbit only for substantially critical PRs and this is one, but the service cap blocks it. That gap is recorded rather than represented as a review.

A physical device, LAN Link session, instrumentation tests and a signed release remain unverified.

## 2026-12-15: Review packet, instrumentation and signing gate

Ran on Linux x86-64 against `7ce8b658e7225a96c87f0c9d2b1db5649638437a`, based on `arena/0.1.6-consolidation` at `07b21007d3e6be8e1a200f528c04d86e7898ef27`.

The review packet is complete for the code and design layers. It is not complete for the device and production-signing layers. The rows below separate what ran from what still needs hardware.

| Check | Command | Result |
| --- | --- | --- |
| Android unit tests | `./gradlew :app:testDebugUnitTest` | 138 tests, 0 failures, 0 errors, 0 skipped across 25 XML suites |
| Android lint | `./gradlew :app:lintDebug` | BUILD SUCCESSFUL, 0 errors in the debug report |
| Debug APK | `./gradlew :app:assembleDebug` | BUILD SUCCESSFUL, `app-debug.apk` 20,786,168 bytes, SHA-256 `5e362f13a04a85c830d09422a3411aa35881cc98367b52757bdfdb78763c9b08`, version `0.1.0-debug`, no input method service |
| Unsigned release APK | `./gradlew :app:assembleRelease` | BUILD SUCCESSFUL, `app-release-unsigned.apk` 14,092,014 bytes, SHA-256 `d7ef22a73ac8883f41839979bea7e26beb13e7b68b4bf55e2ba48b576b6cf60b`, package `com.mausvoice.mobile`, target SDK 35, no input method service |
| Test-signed release APK | `MAUSVOICE_ANDROID_SIGNING_PROPERTIES=/tmp/release-signing.properties ./gradlew :app:assembleRelease` | BUILD SUCCESSFUL with a locally generated test keystore, `apksigner verify` reports one signer, certificate `CN=mausVoice Test`, SHA-256 `127dd3d094c73428f6e20f2edfe2d75e7d93a18bf62a2dc2ef59401bb53022f6` |
| Instrumentation compile | `./gradlew :app:assembleDebugAndroidTest` | BUILD SUCCESSFUL, `app-debug-androidTest.apk` 961,694 bytes |
| Instrumentation run | `./gradlew :app:connectedDebugAndroidTest` | FAILED, `No connected devices!` because this sandbox has no `/dev/kvm` and no emulator image |
| Preview captures | `:app:testDebugUnitTest --tests '*PreviewScreenshotTest*'` | 33 tests, 33 PNGs across phone and wide widths in light and dark |
| Signing gate tests | `node --test scripts/ci/validate-android-signing.test.mjs` | 5 tests, 0 failures |
| CI guard tests | `node --test scripts/ci/*.test.mjs` | 802 passed, 0 failed |
| Workspace lint | `pnpm run lint` | 4 tasks successful, 0 warnings, 0 errors |
| Workspace typecheck | `pnpm run check-types` | 10 tasks successful, 0 errors |
| Docs format | `node_modules/.bin/prettier --check apps/android/README.md docs/mobile/*.md docs/RELEASE.md` | All matched files use Prettier code style |
| Skills lock | `pnpm run skills:verify` | 54 of 54 locked skills verified, 6 unrecorded |

The Compose instrumentation suite is `apps/android/app/src/androidTest/kotlin/com/mausvoice/mobile/ui/AppFlowTest.kt`. It covers a fresh install through all three onboarding steps to Home, and navigation from Settings to Writing styles. The test APK compiles. It cannot execute here because the host has no `/dev/kvm` and no Android emulator image.

The signing gate is `scripts/ci/validate-android-signing.mjs`. It returns `signed` when all four secrets are set, `unsigned` when none are set, and exits 1 naming every missing secret for a partial configuration. `release.yml` calls it before decoding the keystore. `.github/workflows/build-android.yml` does not read secrets, because the repository security policy forbids it on a pull request workflow. The release workflow is the only signing path. The full release procedure is `docs/mobile/release-checklist.md`.

### Design pass

The current preview captures were regenerated and inspected in both themes. Settings, Writing styles, Chat, Home, Permissions and Onboarding were checked for hierarchy, spacing, radius, contrast, selected states, disabled states and bottom bar rhythm. The Settings rows keep the 48 dp touch target, the selected tab keeps a filled pill with an inverted label, the Writing styles radio rows keep a visible selected mark, and the Chat composer stays above the bottom bar. No confirmed visual defect was found in those captures.

Not captured: recording pulse, live transcript, review card, focus rings, TalkBack focus order, dynamic type at 1.3 and 2.0, overlay layering above Gboard or a second keyboard, and the real microphone permission dialog. Those need a device and are covered by `docs/mobile/device-verification.md`.

### Review evidence

At the review head `7ce8b658`, the pull request had 42 passing checks, 5 skipped checks, 1 neutral check and 0 failing checks. SonarCloud reports 0 new issues, 0 accepted issues, 0 hotspots, 0 annotations and 0.9 percent duplication on new code. Kilo reports 0 issues. CodeAnt posted nine findings; eight were fixed with tests and the ninth was answered and resolved with the contract-test evidence. The pull request is mergeable and has 0 open review threads.

Not run: a physical Redmi 15C or Android 17 device, LAN Link pairing and sync, remote dictation start and cancel, and a production-signed APK. The four signing secrets are absent. No public release was published.
