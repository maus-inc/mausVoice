# Issue #437: merge blockers and next-cycle brief

This is a working review and handoff, not a claim that the audit is complete. It
is written as the senior developer's direction to the next implementation cycle.
The detailed observations and their limits remain in
[overlay-interaction-evidence.md](overlay-interaction-evidence.md),
[overlay-naming-and-icons.md](overlay-naming-and-icons.md), and
[overlay-corner-ladder.md](overlay-corner-ladder.md). When a finding changes,
update the evidence and this brief; do not silently replace an uncertainty with
a passing claim.

## Status correction, 2026-12-30

This brief records an earlier cycle. Every blocker below was raised against a head that has
since moved, and each one now has a closure on the branch head or a recorded environment
limit. Read the blocker text as history and this section as the current state. The merge
still needs the human's explicit authorization, which this correction does not grant.

1. The individual overlay audit. Closed. [The runtime instance audit](437-runtime-instance-audit.md)
   records 84 runtime instances across 85 rows, each with a dark frame and a light frame, and
   its candidate reconciliation resolves every discovered file to an instance, to a wrapper
   that renders no overlay, or to the one Windows caption tooltip recorded under remaining
   gaps. The record now carries a second re-check block that pairs the 106 frames the rows
   cite and fails when a light frame is not brighter than its dark partner, when a pair is
   byte identical, or when a frame is under 400 by 300. Measured: 235 images, 0 out of order,
   0 byte identical, 0 undersized.
2. Design and behavior acceptance. Closed by the frames and by the regressions that pin each
   finding, at `apps/desktop/src/components/common/ContextMenuSurface.test.tsx`,
   `apps/desktop/src/components/common/ElasticSlider.test.ts`,
   `apps/desktop/src/theme-overlay-surfaces.test.ts`,
   `apps/desktop/src/components/common/dialog-accessible-name.test.ts`,
   `apps/desktop/src/components/common/dialog-focus-restoration.test.tsx` and
   `apps/desktop/test/helpers/css-cascade.ts`. The preview specs are regenerated from the
   component shapes rather than hand written.
3. Evidence for every requested visible change. Closed by the candidate reconciliation, which
   names the driven instance behind each candidate file and leaves one recorded exception.
4. Native behavior, devices and platform parity. Environment limits, recorded rather than
   closed. This sandbox has no `/dev/input`, no `/dev/uinput` and no compositor, so the
   global hotkey, physical audio output and the pill's translucent compositing are unverified
   here, and the Windows caption overlay needs a Windows 11 desktop. The installers are
   inspected, not executed.
5. The receiver lifecycle and the dictionary partial save. Closed. The receiver keeps its
   generation guard, and `apps/desktop/src-tauri/src/system/remote_receiver_listener.rs` holds
   `stale_listener_exit_never_disables_a_replacement_generation`. The Add term dialog holds
   the draft when a save outcome is unknown, refuses a duplicate submission and offers an
   explicit copy action, covered by
   `apps/desktop/src/components/dictionary/AddTermDialog.test.tsx`.
6. The full-diff standards review. Closed. The receipt for the branch head is present, and
   `node scripts/ci/standards-review.mjs check-pr` accepts it.
7. Exact-head local verification. Closed. The code head ran typecheck, build and the full
   test suites green, and lint green on Linux and Windows. The macOS lint job never acquired
   a runner, so it proves nothing either way, and the hosted gates re-run on each later head.
8. Hosted checks and independent review. Current on the head. SonarCloud reports 0 new
   issues and a passing gate. CodeRabbit's incremental review is skipped by its own
   configuration, CodeAnt skips a diff over 100 files, and a Kilo run starts only from the
   Kilo dashboard, so that review is a human action rather than something the branch can
   trigger.
9. The PR description. Current. It carries the verification gate, the folded research and
   review records, the round log and the visual evidence, and `check-pr-body` passes on it.

## Decision: do not merge

As the senior developer, I would not merge [PR #454](https://github.com/maus-inc/mausVoice/pull/454)
yet. This decision is based on the incomplete acceptance criteria and stale
verification below, not a conclusion that every change is defective. Do not
merge without my explicit authorization, even after the gates pass.

### Latest continuation checkpoint — 2026-12-05 UTC

The current committed HEAD is `4871b5c27b9699c1fa80030d8ca6ddcf64468dc4`,
including the merge of fetched target `c270e68c64c34ce2bfed014473bbaaf17ac29aa8`.
The following are **uncommitted working-tree changes**, not hosted PR content:

- `ElasticSlider` now normalizes keyboard commit values to configured decimal
  precision. A new `AudioDialog` regression test reproduced MUI's `0.35 + 0.05`
  callback artifact (`0.39999999999999997`) before the fix, then verified that
  ArrowRight/ArrowLeft commit `0.4` and `0.95` to their respective actions.
  Targeted AudioDialog, ElasticSlider commit-queue and SettingSlider tests pass
  (14 tests). The full `pnpm --filter desktop test` rerun then passed 565 files
  and 7,249 tests, with 2 files and 54 tests skipped. Desktop lint/typecheck,
  WDIO TypeScript check, root lint and Prettier checks pass.
- The current preview production-component browser flow was repeated against a
  fresh `build:preview` of this source: Chromium 156, light/dark, 360×380 and
  800×600, with the two exact values and matching `40%`/`95%` accessible value
  text and no page errors. This is still preview-bridge evidence, not native
  audio effect or durable persistence evidence.
- The History native contract's failed precondition is now diagnosed: its
  preview runtime starts as `populated`; the contract had asserted an empty
  state without selecting the `empty` fixture. The WDIO contract now explicitly
  selects that scenario. A Chromium preview run using the same toolbar flow then
  rendered the empty History title and supporting sentence at
  `/dashboard/transcriptions` with no page errors. The updated contract has
  passed its WDIO TypeScript check but **has not been rerun in native WebDriver**
  because the exploratory native binary was removed to recover disk space.
  See `437-native-webdriver-smoke.md` for the boundary and source of this
  diagnosis.
- Current-tree verification is not final-head verification: the assigned-base
  Fallow new-only gate exits 0 but reports repository diagnostics, 14 dead-code
  items, 110 complexity findings and 15 clone groups; 20 complexity measures
  worsened against the base. It flags the touched `ElasticSlider` function size
  as warn-only (122 to 133 lines). This
  needs exact-head standards disposition, not suppression by label. The CS01–CS08
  receipt remains unfilled; the individually reconciled overlay audit remains
  incomplete; packaged production-flavor/WebView acceptance is unverified; and
  PR #454 is still open on its old hosted head. Do not push, merge, or call this
  issue complete on the basis of this checkpoint.

Earlier continuation checkpoint (2026-12-05 UTC; local HEAD `4c7d1d77b55be3b1dac872a7b84d1fc5e0d84037`; verification includes the current-target merge, full test/lint/type checks, and current-tree Chromium checks for AudioDialog and AddTermDialog):

- **Fresh working-tree checkpoint, 2026-12-05 UTC (uncommitted):** local HEAD is `4c7d1d77b55be3b1dac872a7b84d1fc5e0d84037`; current fetched target `767443442415b2157a6007176d4327ed985187dd` is an ancestor of local HEAD after a clean three-commit merge from prior target `c16fa1bcb97818b173bb7743d35676da5fed8e88`. Local is 302 commits ahead of that target and 2,944 commits ahead of hosted PR head `e69cb5a4f3947249a7d16fb7dfea2728e0f50f03`; the hosted head is an ancestor of local HEAD. The live PR API still reports OPEN, APPROVED on that old head, and `DIRTY`/`CONFLICTING`; it also reports base SHA `5efdb22f68567368fba7ff389efd6caf716ac79d` even though the base branch currently resolves to `767443442415b2157a6007176d4327ed985187dd`. Hosted PR stats remain 94 files (+3,782/−505) at the old head/base, while the intended current-target local diff is 910 files (+39,183/−2,741). Reconcile this base/head scope discrepancy with the live PR before any push; do not imply the old hosted diff represents the current candidate. The source-count correction and inventory refresh are committed. Full Turbo tests pass 7,244 tests with 54 skipped; `pnpm run lint` and serial all-workspace typecheck under Node 24 pass. Current-tree Chromium 156 checks now exercise the actual preview-route AudioDialog sliders and AddTermDialog replacement/discard/focus paths; exact limitations are recorded in their evidence notes. The exact-head full-diff standards receipt remains unreviewed placeholders; do not push or bypass the pre-push gate.
- On the product-code tree before the latest documentation/evidence-only commits, desktop `check-types` passed in a serial all-workspace `pnpm run check-types` using Node 24 (Astro requires Node `>=22.23.4`; system Node 22.22.3 initially refused). Desktop `lint` and `pnpm run lint` passed (Prettier, Oxlint zero warnings/errors on 1,314 desktop files, preview lint, docs prose/figure lint, and UI lint); scoped Prettier/diff checks and `build:preview` also pass. The current evidence-note changes separately passed Prettier, docs prose/figure lint, and `git diff --check`. The preview build completed after 18,261 modules transformed, with existing browser-externalization, Zod annotation, mixed dynamic/static import, and large-chunk warnings. Focused UI verification passed: picker/API-key/agent-dialog suites, 56 tests; AddTermDialog/DictionaryPage-create/term-repository suites, 36 tests; onboarding/settings microphone selector integration and OpenRouter picker tests, 10 tests. These runs are working-tree verification, not a commit- or hosted-head attestation and not packaged-Tauri/native/assistive-technology evidence. The first all-workspace typecheck attempt under Node 22.22.3 failed because Astro requires Node `>=22.23.4`; a concurrent Node 24 attempt was killed with exit 137 under memory pressure. A serial all-workspace rerun with Node 24 passed. The full test suite also passed serially after the source-count correction. **New 2026-12-05 context-menu follow-up:** a regression first observed MUI menu rows at `tabindex="0"` while the menu container owns focus and `aria-activedescendant`; rows now use `tabIndex={-1}`. Six focused ContextMenu suites passed 29 tests; desktop typecheck, targeted Prettier/Oxlint, diff checks, and preview build passed. The preview build completed 18,261 transforms with the existing large-chunk and bundler warnings. This remains jsdom/shared-component evidence, not per-caller Chromium, native WebView, screen-reader, or full-suite verification.
- The latest assigned-base Fallow audit after the OpenRouter extraction and compact-layout style extraction exits 0 with verdict **warn**: 14 dead-code findings (none newly introduced), 110 complexity findings (32 introduced, all warn-only), and 15 clone groups; it also reports the existing malformed docs workspace glob. No OpenRouter catalog function or `DualPaneLayout` function is now reported as a new complexity finding, but `OpenRouterModelPicker` still has a worsened cognitive score (29→30, warn-only). The standalone `openrouter-audit.tsx` browser fixture is now declared as an explicit Fallow entry because its HTML harness loads it as an independent dev server entry; it is not product code. The `DualPaneLayout` style decisions are split into named standard/stacked pane styles and small selectors to remove its newly introduced complexity error without changing the layout contract; its onboarding/microphone focused tests pass. This is a warned audit, not a clean report; inspect inherited dead-code findings and introduced complexity warnings before any gate claim.
- PR #454 is open on `arena/5bde659e-mausvoice`; hosted checks and approval remain tied to `e69cb5a4f3947249a7d16fb7dfea2728e0f50f03`. The fetched current target `767443442415b2157a6007176d4327ed985187dd` is contained locally; local history is 302 commits ahead of target and 2,944 ahead of hosted PR head. GitHub still reports `DIRTY`/`CONFLICTING`; its PR API base SHA is stale relative to the current base branch tip, and the hosted head remains old. This is a branch-history/review-scope blocker, not permission to push. Do not rebase, merge target into the topic, push or merge the PR until the intended integration path is decided and reviewed.
- The latest local commits extract `ElasticSlider` style normalization, refresh the 174-site overlay candidate snapshot (85 files among 736 production TypeScript files), and configure the React `act` test environment for the dialog focus test. The latter removed the unsupported-environment warnings; focused dialog, slider, dictionary, home and local-style suites passed, including 59 tests across five dictionary/slider files, 18 tests across five dialog/diagnostics/microphone files, 48 tests across seven home/dialog/i18n files, 49 local-style tests, and the five native-hook CI-policy tests. `pnpm --filter desktop lint` passed on 1,296 files with zero Oxlint warnings/errors; Rust formatting passed via `/tmp/rust-tools/bin/cargo fmt`.
- The exact-head serial full desktop suite at `ef0763e231a60021e3313da40103449199ac9d0b` passed: 7,111 passed, 54 skipped, zero failed across 554 passed files and two skipped, in 1,014.45 seconds. The later dictionary empty-state UI change was verified with 81 focused dictionary, dialog and i18n tests, desktop typecheck, lint and UI lint; the full suite has not been rerun after that UI-only commit. New empty-state copy is cataloged and required across all ten locales, but these translations have not had native-language review. The earlier clipboard labels remain machine-level catalog presence only, not language-quality review.
- The Dictionary successful-zero-term state was upgraded from ScrollListPage's generic “It's quiet in here” fallback to a localized, one-action teaching moment with a custom hand-drawn SVG mapping a spoken waveform tile to a preferred-spelling tile. The line art inherits the theme primary color, is decorative to assistive technology, animates once rather than looping, and settles to a complete still under `prefers-reduced-motion`. Loading, successful-empty and load-error/retry remain separate; the header action is removed in the empty case so there is one CTA, which opens AddTermDialog. The CTA says “Add term,” not “Add your first term”: the data model does not remember whether a user previously added and deleted all terms, so the copy avoids a false first-run claim. This follows GitHub Primer's guidance to explain feature purpose, use a purposeful graphic and one primary action, while keeping error states distinct: https://github.com/primer/design/blob/main/content/ui-patterns/empty-states.mdx. The component and state transition are covered by the focused 81-test run; no native-device or visual screenshot review was performed.
- The branch note's actual base is `8c9b78cd2fcd92d1ffd21008f98a637e4549b26b` (also the merge-base of the topic and that SHA), not the later `c130021b` used by the earlier continuation. Re-running the Fallow audit against the assigned base with `FALLOW_AUDIT_BASE=8c9b78cd2fcd92d1ffd21008f98a637e4549b26b` exited 0 with verdict `warn`: 12 inherited dead-code findings, 92 complexity findings (27 introduced, 65 inherited), 12 duplicate clone groups (three introduced), 17 inherited findings worsened, and three diff-risk items; no introduced complexity finding has effective severity `error`. This is not a clean report. Fallow still emitted workspace/glob diagnostics. Against the later c130 baseline, AddTermDialog had been an introduced complexity error until the targeted refactor; the assigned-baseline audit also passes with warnings only.
- A fresh simultaneous four-shard run timed out after 600 seconds with resource-sensitive failures. It is superseded for renderer unit coverage by the later serial full-suite pass above.
- Follow-up on the dictionary recovery gap found that an uncertain-save alert said “Copy your text” but offered no explicit copy control. Add term now has a Copy text action after uncertainty; it copies the exact glossary draft or a replacement draft with localized “Original term” and “Replacement term” labels, reports success, and offers a manual-selection fallback if clipboard writing is unavailable. Regression tests cover successful/error clipboard outcomes and both draft modes. A new fallback message was added in all ten locales; catalog-presence passed, but those new translations still need human language review. This renderer affordance does not resolve durable operation identity or authoritative recovery.
- The standard packet generator failed because it fetched the advanced target tip `5bd2abca`, which is not an ancestor of this topic. The packet was last regenerated manually for head `9108d6e9` against assigned branch base `8c9b78cd2fcd92d1ffd21008f98a637e4549b26b`; it is now stale after the dictionary UI commit and must be refreshed against the final committed tree. The complete CS01–CS08 review remains incomplete: the roughly 1.07-million-line patch has not been read in full, `receipt.md` remains a placeholder, and target drift must be reconciled before the PR's actual merge diff can be certified.
- The per-instance overlay audit remains open; the discovery file is candidate-only. Durable dictionary operation identity, authoritative settlement and restart-safe draft recovery remain unresolved. Native desktop tests and binding regeneration remain blocked by missing locked offline crates. Hosted checks are stale. Keep the PR open and do not merge.

Earlier CS03/CS06 work in this handoff remains applicable: the auto-learn privacy race and edit-watch persistence guards were fixed with deferred regression tests; the SettingSlider queued-readout test was validated with a reverted negative control; and Add term catalog presence was checked across ten locales. Those results do not replace native runtime, language-quality or privacy review.
Snapshot when written:

- Local branch `arena/5bde659e-mausvoice`: `91b71bd12f9553f471a46532efe58f49d45cf6c2`.
- Fetched base `arena/0.1.6-consolidation`: `066e41abd5928162dc0c273f248f37e4f0a0e784`, contained in the local head.
- PR head: `e69cb5a4f3947249a7d16fb7dfea2728e0f50f03`; GitHub reports it as **BEHIND**. Its review decision is approved, but that approval is not for the local head and does not waive the acceptance criteria.
- Local base-to-head change at this snapshot: 492 files, 12,725 text additions and 1,054 deletions, including 340 evidence assets. The broad change and adjacent lifecycle work require careful review; counts are not a quality assessment. This brief itself is not included in those counts.
- The branch contains substantial work not on the PR, including receiver lifecycle fixes, individual tooltip fixes and related evidence. Do not imply that the PR currently contains them.

## Blocking points and required closure

### 1. The promised individual overlay audit is not finished

Issue #437 requires every actual desktop dialog, popover, menu, picker, tooltip and
other popup-like surface to be inspected individually. A source inventory, a
shared-component test, a dialog opening once, or a geometry matrix is not that
audit. The current evidence record explicitly says it is incomplete. CodeAnt
also identified the per-surface audit as a P1 in issue comment `7479928525`; its
hypothesis is supported by our own record, regardless of its bot origin.

The [source-discovery queue](437-overlay-audit-queue.md) is an initial set of 74
candidate files, not a claim that 74 surfaces were inspected. It explicitly
leaves every candidate open for per-instance reconciliation.

For every instance, record the route or trigger, purpose, actual states exercised,
layout and grouping judgement, keyboard and pointer interactions, focus and
restoration, accessible name/description, light and dark rendering, short and
narrow window behavior, scaling, long content, finding, severity, resolution,
evidence, and any inapplicable or unavailable state. Include nested controls and
conditional overlays, not just component filenames. Reconcile the starting list
in #437 with the current source: renamed or removed components need a reason,
not an assumed pass. Refresh discovery of MUI and custom surfaces and check for
surfaces introduced by base changes. Inspect the actual product route where
possible; explicitly mark a fixture, simulation, inaccessible account state, or
unavailable device. A result is incomplete if only one instance of a shared
component was tested and its siblings were claimed as inspected.

The existing documentation includes default-state and geometry matrices but
also explicitly calls out unchecked individual states and routes, for example
model pickers and provider success/failure, microphone devices, actual account
flows, destructive operations, remaining summary rows, and native or screen-reader
paths. Use the detailed evidence record rather than treating this non-exhaustive
list as the whole inventory. Perform the work, prioritize user impact, fix the
actual findings, and rerun their scenarios; an expanded checklist alone does not
satisfy the issue.

### Additional finding: style-picker edit is not keyboard reachable in the list

A synthetic Chromium audit found that Tab from the open style list could not reach the edit button nested inside an option. A subsequent local change replaces that nested action with a separate edit menu and tests keyboard access without changing the selection; see [the interaction evidence](overlay-interaction-evidence.md). This removes the observed preview obstruction. A subsequent local sticky-header focus-offset change also preserved scroll in synthetic style and dictionary Chromium cases; native and screen-reader behavior and the full picker audit remain open. Do not treat the partial matrix as merge clearance.

### 2. Design and behavior acceptance must be demonstrated, not inferred

Revisit the full `apps/desktop/DESIGN.md`, design baseline, `engineering/design-skills.md`,
repository instructions and the complete applicable impeccable and antislop
suites. The bundled impeccable detector/engine could not be run in this sandbox;
its absence is not a pass. Apply the guidance to each touched surface through
small changes, running, screenshots and visual review. Judge composition,
hierarchy, spacing, sizing, clipping, control states and readability, not only
CSS tokens or tests. Avoid a universal overlay abstraction and unrelated settings
redesign. Use the existing motion system and keep the broader motion scope with
#311.

In particular, retain a traceable investigation of AddTermDialog's glossary and
replacement modes and both AudioDialog sliders. Check all meaningful slider
states, percentage/value agreement, keyboard and pointer input, persistence,
small windows and both schemes. A preview or a synthetic fixture cannot verify
native audio output or durable storage. Do not introduce a behavior or persistence
change solely for styling. The focused Audio short-window finding and its
synthetic Chromium verification are documented in
[437-audio-short-window-evidence.md](437-audio-short-window-evidence.md); the
AddTermDialog and History menu compact findings have separate partial records
in [437-add-term-compact-evidence.md](437-add-term-compact-evidence.md) and
[437-history-menu-compact-evidence.md](437-history-menu-compact-evidence.md).
These close only their reproduced browser-layout findings, not the native or
full-audit blockers.

### 3. Evidence does not yet cover every requested visible change

The user requested screenshots **and** GIFs for each change. Inventory each
visible change against actual before/after files and a truthful capture showing
the relevant interaction; mark non-visual changes as not visually applicable,
not as pictured. Inspect frames and named stills, not only automated verdicts.
Where capture checks fail, record the failure and fix the capture or explain the
blocker; never weaken validation to turn it green. Current gaps include the
short Audio focus, keyterms disclosure, and narrow API-key GIFs whose caption OCR
failed. The latest style edit GIF passed with an ambiguous selector and a long
static hold warning; it depicts a preview fixture, not native persistence.

Some earlier scripts set the DOM theme attribute after load, which the app could
overwrite. Re-run any such claimed dark-mode check by setting `mui-mode` before
navigation and asserting the actual scheme and rendered colors. A label in a log
is not proof. CSS zoom is not native OS display scaling. Keep screenshots tied
to the actual version and state shown.

### 4. Native behavior, devices and platform parity are not established

Browser preview and isolated Rust tests do not prove a packaged Tauri interaction,
actual microphone/audio behavior, native focus, physical scaling, real pairing,
real provider behavior, screen-reader announcements, or durable save/reload.
Prior local native tests used an offline sysroot and vendor payload whose host
integrity/provenance were not fully established; several font symlink checksums
failed on the host, even though an isolated reconstruction passed. The regular
Cargo check stopped on missing sidecar binaries. A supplemental check and tests
used `TAURI_CONFIG` to omit those bundle entries, so they do not verify packaging.

Use a verified toolchain and genuine sidecars, preferably the supported CI and
real or appropriately provisioned target environments. Exercise Tauri's actual
start/stop/restart and preference write paths, failure and rollback, including
port conflict and late completions; verify the persisted value by reopening the
real application. Check platform-specific keyboard/focus and at least the
supported platform adapters to the extent their environments allow. Record exact
OS, build, hardware, fixtures, and skipped cases. External hardware, credentials,
screen readers, and hosted OS access may need a human or CI; name a specific
unavailable dependency rather than inventing evidence.

### 5. Receiver lifecycle still has boundary risks worth targeted testing

The local receiver fix clears only the active listener generation on exit,
signals shutdown, releases its socket and notifies restart waiters. An isolated
harness rejected removal of the generation guard, and 20 receiver-filtered tests
passed in the desktop library binary. They do not inject an actual
`TcpListener::accept` failure or drive the full Tauri command. The Multi-device
dialog polls status while open; live notification elsewhere has not been
verified. Validate concurrent stop/start and replacement ownership at real
handoff boundaries, failed bind, preference rollback failures and the status a
user sees. Do not broaden this into an unrelated receiver rewrite; preserve
existing data and explicitly expose partial outcomes. See the receiver section
of the evidence record for the exact provenance and limits.

### Dictionary partial-save risk discovered after the snapshot

A synthetic integration probe reproduced a partial Add term submission: the
first glossary item saved, the second failed after the dialog closed, and the
reopened draft was empty. This is a real UI-boundary failure in the test setup,
not proof of a real SQLite failure. It remains unresolved and is a merge blocker.
Do not suggest blindly retrying the batch: successful or ambiguously committed
writes could be duplicated. Design and test a safe partial/unknown-outcome and
reconciliation strategy, including local-data clear, dismissal, and actual
producer-to-reload behavior. The evidence record describes the separate
post-create callback rollback fix and its limits.

### 6. The required full-diff standards review is incomplete

The local review packet at `.git/standards-review/` is stale (`f141e5e`); its
receipt contains placeholders, not a valid attestation. Some partial patches
were read, but they are not a complete review of the current base-to-head diff.
The remote PR currently shows failed full-diff coding-standards checks among its
checks. Do not bypass the pre-push hook, forge a receipt, or describe reading a
subset as applying the entire standard.

After implementation is actually stable, prepare a fresh packet for the exact
contained base and final committed head. Read the entire `CODING_STANDARDS.md`
and complete diff, including changes inherited from base merges as required by
the gate. Apply CS01–CS08 to the relevant resource ownership, data/contract,
privacy, provider, platform, UI, test-oracle and CI-policy boundaries; trace real
interleavings and outputs rather than accepting a type or fixture alone. Fix
findings, re-review changed parts, and only then write an accurate per-rule,
diff-specific receipt. Any new commit makes the head-specific receipt stale.

### 7. Local verification needs a final, reproducible, exact-head run

The last full local run during the style-tooltip work completed 22/22 Turbo
tasks; desktop reported 499 files and 5,808 tests passed, 2 files/54 tests
skipped. Format, 54/54 locked skills, the new-only Fallow gate and 801 CI policy
tests also passed; Fallow reported inherited complexity and duplication
warnings. That run preceded the final test-only commit `91b71bd` and this brief.
The changed test was subsequently run alone and passed; removing the tooltip
reset made the reopened-hover assertion fail, and restoring it passed. Do not
call the earlier full run an exact-final-head result.

At `832c352`, the supplemental offline desktop Rust library suite passed 1,023
tests with 55 ignored under the unverified-toolchain and sidecar override
limitations above. The 20 receiver-filtered tests passed separately. Re-run the
required repo gates, fresh generated bindings, relevant native gates and targeted
counterexamples on the final tree; identify skipped tests and investigate
failures without weakening tests or gates. Use bounded serial builds where the
sandbox cannot sustain concurrent jobs. Preserve logs with the associated SHA.

### 8. Hosted checks, scanners and independent review are stale or missing

The current remote head is `e69cb5a`, not the local head. Its prior desktop
builds, tests, lint and Sonar check passed; historical Sonar reported zero new
issues and 0.0% new duplication, and DeepScan passed on that old head. Those
results do not apply to unpushed changes. GitHub currently reports the PR behind,
and lists failed standards checks. CodeRabbit's latest check was skipped after
rate limiting, not a completed substantive review. The latest CodeAnt approval
is also on the old head. An approved review decision, resolved thread, neutral or
skipped integration, or old green badge is not a current-head assessment.

After a legitimate push, wait for required Linux, Windows and macOS CI and inspect
actual job conclusions and SHAs; verify fresh Sonar zero new issues/duplication
and fresh DeepScan. Review all older comments as hypotheses against the actual
final tree and record fixed, already covered, inapplicable or unresolved with
specific evidence. Obtain a substantive CodeRabbit review and the user-requested
six meaningful CodeAnt review rounds. Historical substantive rounds exist; do
not relabel them as six fresh reviews of unpushed work. Request a new round only
when a meaningful revision warrants it, and document the reviewer, reviewed SHA,
finding and disposition. If rate limits, service access or lack of meaningful
new changes prevent the requested rounds, report that as a blocker rather than
manufacturing activity or claiming completion.

### 9. The PR description is stale and cannot serve as final evidence

Reset the body from scratch in simple language after the work is stable. List
every change, describe actual behavior and scope, link before/after screenshots
and GIFs for each applicable visible change, and describe tests, platforms,
fixtures, limitations and unresolved risk. Do not imply mocks are native, or
that non-visual changes have a meaningful screenshot. Include the genuine
standards receipt for the final base/head when earned. Check the existing older
review history without letting a long historical log replace a readable summary.
Verify links and run the body/evidence policy against the exact final head.

## Next-cycle instruction, in my voice as senior developer

> Continue on the existing `arena/5bde659e-mausvoice` branch. Start by refreshing
> the base, PR head, instructions, issue and this handoff; preserve any unrelated
> user work. Build a complete per-instance audit matrix from the live source and
> the existing evidence, then work through it in priority order. For each real
> defect, reproduce the current failure, make the smallest coherent design-system
> fix, test a counterexample and a green result, and inspect real rendered states
> in both themes and relevant sizes. Do not invent native, persistence,
> accessibility, review or capture results. Treat the existing extensive work
> as evidence to verify and build upon, not as a reason to mark unchecked items
> complete. Keep scope with #437 and coordinate broader motion with #311.
>
> Then verify actual native lifecycle and persistence boundaries with a trusted
> environment; reconcile screenshot/GIF evidence; perform a genuine full-diff
> standards review; run the exact-head gates; push only when the hook's real
> requirements are met; and obtain fresh hosted checks and substantive reviews.
> Reset the PR description only with evidence that actually exists. Record every
> remaining limitation with its owner and next action. Continue autonomously until
> the acceptance criteria are met or a genuine external blocker prevents them.
> Never merge without explicit authorization.

## Reproducibility and working artifacts

- Detailed inventory, interaction notes and links to committed evidence:
  `docs/decisions/overlay-interaction-evidence.md` and the two design decision
  records linked at the top. Their historical state observations are not all
  final-head proofs.
- Local logs (ephemeral; copy or summarize important results before the sandbox
  changes): `/tmp/ba/verification-style-view-{turbo,format,skills,fallow,ci}.log`,
  `/tmp/ba/desktop-native-832c352.log`, `/tmp/ba/receiver-limited-regression-test.log`,
  `/tmp/ba/style-view-{before,after}.log`, and
  `/tmp/ba/style-view-reset-mutation2.log`. The full Rust build target was
  removed to recover disk space; logs and repository tests remain.
- Latest reviewed visual fixture: `docs/assets/437-style-view-focus/`; the
  recording was validated with warnings and its named stills/contact sheet were
  inspected. Other capture attempts with failed OCR must remain labelled failed.
- The PR's existing body and bot/review records are historical snapshots; fetch
  them again before relying on them. `/tmp/pr454-new.md` and `/tmp/ba/` are
  conveniences, not durable evidence or substitutes for GitHub's current state.

## Verification after the dictionary callback fix

At local code commit `1f6fa9d`, a subsequent serial repository run completed
22/22 Turbo tasks; desktop reported 500 test files/5,810 tests passed and 2
files/54 tests skipped. Format, 54/54 locked skills, the new-only Fallow gate,
and 801 CI-policy tests passed. Fallow retained inherited warnings. The log
prefix is `/tmp/ba/verification-1f6fa9d-`; documentation was being updated around
this run, so these results are not presented as an exact-final-tree attestation.
The receiver native qualifications and all outstanding gates above still apply.

## Add term mitigation after the original blocker assessment

The earlier per-term mitigation retained the draft and warned after an unconfirmed response, but did not make bulk insertion atomic. The current `DictionaryPage.addGlossaryBatch` path now builds distinct term IDs, calls `LocalTermRepo.createTermsAtomically`, and publishes the returned rows together only after the batch confirms; native `insert_terms_atomically` commits the terms in one SQLite transaction. This closes the former “first row committed, later row rejected” partial-transaction case for this producer. It does **not** resolve a lost/ambiguous IPC response: the database may have committed the entire batch while the renderer retains a draft and blocks same-session retry. A background list read can race delayed native work and is explicitly not treated as proof; draft recovery is still in-memory only, and duplicates/concurrent edits, page/process loss, clear ordering, and indefinite pending work remain material risks. `AddTermDialog`, `DictionaryPage.create`, and `term.repo` focused suites passed 36 tests on the current working tree, including unknown-batch-result, clear-gate, duplicate-input, producer-to-reload, and no-blind-retry cases. That is component/repository-fixture evidence, not packaged IPC, native SQLCipher or restart-safe reconciliation. The exact scope and limitations remain in `overlay-interaction-evidence.md`, `437-overlay-audit-queue.md`, and `437-durable-write-reconciliation-proposal.md`.

### Local verification at `6a33e60`

After the pending-selection guard and the standalone settlement-race test, a forced serial Turbo run completed 22/22 uncached tasks, including desktop 504 test files / 5,867 tests passed and 2 files / 54 tests skipped. Repository formatting, 54 locked-skill checks, the Fallow new-only audit (with inherited warnings), and 801 `scripts/ci` tests also passed. The standalone plaintext SQLite experiment passed 16 parent tests and Clippy under the reconstructed offline toolchain; child-only tests are invoked by their parents. These results apply to that local code head, not a hosted PR head, packaged Tauri IPC, SQLCipher, assistive technology, or power-loss testing. They do not resolve the privacy, recovery, clear/fencing, receipt-retention, or uncertain-write blockers above. No merge-readiness conclusion follows.

### Dictionary update/delete clear fencing

The term update and delete commands previously captured their native generation only when Rust received the command. A delayed pre-clear invocation could therefore be accepted after clear; if an ID were reused in the new data, that old update or delete could modify it. The repository now obtains a generation under the frontend write lease before dispatch, and native update/delete handlers require and validate it under the existing write mutex. This extends the existing process-local create fence, not a durable epoch or general clear-data solution. The preview also checks tokens and refuses updates to missing/deleted rows, matching the native query's no-resurrection behavior.

An actual-source SQLite/gate harness recreated a term with the same ID after clear, checked that old update and delete tokens could not touch it, then confirmed fresh operations work. Before the change the stale update was accepted; separately removing either new guard made the corresponding assertion fail. The fixture intentionally forces ID reuse to expose the ordering boundary; it does not establish its likelihood in production or exercise Tauri transport. Nine focused TypeScript suites passed 120 tests; the isolated native harness passed 17 tests (one ignored child fixture is invoked by its parent) and Clippy. Bindings were regenerated by the desktop crate under the reconstructed offline toolchain, whose provenance remains unverified. Rejected or hung mutations remain uncertain, a process restart resets this generation, other commands do not inherit the guarantee, and packaged/SQLCipher behavior remains unverified.

The desktop library test binary was also rebuilt with the same reconstructed sysroot, offline dependencies and sidecar override; its full run passed 1,032 tests with 56 ignored. The initial run could not load `libpulsecommon` until its sysroot directory was added to `LD_LIBRARY_PATH`; the rerun passed. This is native library test coverage, not a trusted release build, packaged application, real IPC transport, production-encrypted database or power-loss verification.

### Dictionary edits and deletes also have unconfirmed outcomes

Three synthetic `DictionaryRow` integration characterizations expose a separate unresolved problem beyond glossary creation. A repository double that persists an edit then rejects causes the row to display its previous value although the simulated database has the new value; a delete that persists then rejects restores a row that the simulated database no longer contains. A third double rejects an edit before delivering it, accepts a newer edit, then delivers the older one: the in-memory row still shows the newer value while the simulated database contains the older one. The per-term lane orders JavaScript promise settlement, not detached native work, and its rollback value is only the last confirmed response. At the time of the characterization the snackbar reported only the raw error and did not explain this uncertainty; these tests characterize risk, not desired final behavior. Eleven row tests passed with these cases. The doubles do not demonstrate that a particular native transport actually reorders calls, and the tests do not validate screen readers, localization, real SQLite or recovery. A real fix needs an accessible uncertain-state/draft design and authoritative per-operation ordering or settlement; a reload or timeout alone cannot establish the final result. Do not claim the update/delete fence above fixes this blocker.

### Local verification at `aa7146a`

A forced serial repository run at this local code head passed 22/22 uncached Turbo tasks; desktop reported 504 files / 5,874 tests passed and 2 files / 54 tests skipped. Formatting, 54 locked skills, 801 CI-policy tests and the Fallow new-only gate passed (Fallow retained inherited warnings). The rebuilt desktop library suite separately passed 1,032 tests with 56 ignored under the unverified reconstructed native environment. These are not hosted CI, packaged app or exact-final-tree review results, and do not change any blockers above.

### Base refresh and local checks

The local branch includes base `d07e71d` (merge `3b4408f`), including the silver-white light palette and dependency updates. An initial full run failed before meaningful verification because sandbox Node 22.22.3 was too old for the updated Astro; Node 24.24.0 from the npm `node` package was used thereafter, matching the repository's Node 24 major. The stale slider test's rejection of white light surfaces was corrected without weakening its dark-scheme mutation check. At local code head `29963a9`, 22/22 forced serial Turbo tasks passed uncached; desktop reported 505 test files / 5,883 tests passed and 2 files / 54 tests skipped. The updated CI-policy suite passed 890 tests, formatting and locked skills passed, and Fallow's new-only gate passed with inherited warnings. The subsequent elevation dialog change has targeted, not full-head, coverage. Pre-refresh light screenshots are historical and require reassessment; hosted CI and reviews still apply only to the unpushed remote head.

### Later verification and remaining decision

At local code head `db8f069`, a forced serial Turbo run under Node 24 passed 22/22 uncached tasks; desktop reported 508 files and 5,898 tests passed, with two files and 54 tests skipped. This does not run the standalone settlement model, establish native/SQLCipher/IPC behavior, refresh hosted checks or reviews, or complete the individual overlay audit. The model was tested separately as described in the [proposal](437-durable-write-reconciliation-proposal.md), including clear-ordering counterexamples and an unguarded-settle hole.

The transcript UI now keeps an ID-only unconfirmed guard across close/reopen for the lifetime of the mounted editor, and reports a pending result globally after unmount. This intentionally trades availability for caution in that one editor; it does not survive unmount or restart, recover a closed draft, stop retranscription or other writers, or establish the outcome. It must not be presented as durable reconciliation. The open-PR head and hosted review status remain separate from the local commits. The decision remains **do not merge** until the unresolved acceptance criteria, trusted native validation and latest-head review are addressed and explicit authorization is given.

### Base refresh in progress: backup/restore

The base advanced from `d07e71d` to `07faa74`, introducing encrypted full-profile backup and restore, new dialogs, and a restore lease in the shared native write gate. The base is integrated in the local working tree for validation, but the merge commit is pending; locale conflicts were resolved by a three-way key merge with no divergent values, the preview kept both the dictionary generation and backup state, and the global dialog surface uses the base's shared helper, which retains the 14px standard radius. The new backup/restore surfaces and their interaction with the overlay audit, security, draft recovery, and durable reconciliation require their own review; prior base and full-suite results do not cover them.

An actual-source plaintext in-memory SQLite harness now exercises the real dictionary command helpers against the base's restore gate with a synthetic same-ID replacement. It checks pre-restore create, batch, update and delete tokens are rejected while restore is pending and after frontend completion, while fresh update/delete work. Removing the restore generation bump makes the stale-create assertion fail. The harness passes 25 tests with one ignored child invoked by its parent. This is not a packaged restore, SQLCipher, process restart, real IPC or proof that all other producers are fenced. The browser preview's synthetic restore now invalidates dictionary generations and blocks those mutations during the modeled restore/pending phase; its success/cancel tests do not exercise a real archive or native gate.

The first post-refresh TypeScript invocation read stale built declarations for `desktop-native-apis` and failed on backup exports; rebuilding that workspace package fixed it. Eight focused TypeScript suites passed 142 tests, TypeScript then passed, and Fallow new-only passed with inherited warnings. The reconstructed offline native vendor tree does not contain the new `age` dependency (and is missing other new locked crates), so full native build and bindings regeneration cannot currently run in this environment. Do not bypass the bindings hook or describe the base refresh as native-verified. Resolve dependencies from a trusted source and run the actual generator, full native tests and integration review before treating the merge as complete.

The first forced post-refresh serial Turbo run completed 21/22 tasks; desktop had 6,001 tests pass, one fail, and 54 skipped. The failure was an outdated assertion expecting numeric `14` from the dialog style override; the base helper returns the equivalent CSS length `14px`, which is also necessary when the helper is used through MUI's `sx` path. The assertion now checks the token-derived CSS length, and a temporary `18px` mutation fails. The targeted radius/preview suites pass 58 tests. A clean-cache i18n extract/sync left the staged catalogs unchanged at 1,566 keys per locale. The normal merge commit hook was attempted: staged Prettier, oxlint and Rust formatting passed, but bindings regeneration failed on the missing offline `age` crate. No hook was bypassed; the merge remains uncommitted.

After correcting that assertion, a second forced serial Turbo run on the staged integration tree `403a68f056145de9cbdfff7cb43376d254d0f0f4` passed 22/22 uncached tasks under Node 24; desktop reported 520 files and 6,002 tests passed, with two files and 54 tests skipped. This paragraph is a subsequent documentation-only change and the merge remains uncommitted. The preview restoration is a simplified fake: it does not replace a database, prove archive behavior, model every cancellation/recovery race, or establish native parity. The missing locked native dependencies, generator verification, current hosted checks/reviews and the substantive blockers above remain open.

### Backup compact-layout follow-up verification

The backup dialog bodies now provide named keyboard-scroll regions, narrow
footers wrap, and the restore confirmation is in the scrollable review body.
Focused backup and preview suites passed 80 tests; removing the region tab stop
made both dialog regression tests fail, and restoring it passed. See the
[interaction evidence](overlay-interaction-evidence.md) for the synthetic
Chromium cases, screenshots and limitations. An uncached serial Turbo run passed
22/22 tasks, with desktop 520 files / 6,005 tests passed and 2 files / 54 tests
skipped. Two responsive-style declarations were rearranged while the run was
starting, before desktop build and tests; therefore this is not an immutable
final-tree certification. Targeted formatting, TypeScript, oxlint and Fallow
new-only checks passed (Fallow reported inherited warnings), as did 890 CI
policy tests. A subsequent 200% zoom fix changes the dialog CSS and has targeted, not
full-run, verification. Screenshots and this documentation were added
afterward. The merge remains uncommitted; missing offline native dependencies, real restore,
packaged IPC, accessibility review, uncertain-write recovery and current hosted
review/check blockers are not resolved by these results.

### Further discovery and diagnostics follow-up

A TypeScript JSX opening-tag scan is recorded in
[the supplemental discovery snapshot](437-overlay-jsx-discovery.md). It adds
candidates including selects, autocompletes, backup dialogs and floating tips
that the older textual queue did not enumerate. Its bounded name list does not
prove a complete inventory or inspection.

Diagnostics now has a keyboard-scrollable body, compact narrow layout,
explicit logs-folder action, support-bundle privacy notice and a mounted-instance
guard against duplicate export. The user can close it while an export continues.
See the interaction evidence for synthetic checks and the unresolved export
privacy review. The two model input placeholders that were hard-coded English
now use the existing translation. The newest strings were translated in the
catalogs but need independent language review.

The base advanced again to `eabacacac6f7e855cc50cf9172ae8ff5a832de23` while
the `07faa74` integration is still uncommitted. Its only diff from that base is
`.coderabbit.yaml`; it has not been merged into this working tree. Hosted PR
state and checks still describe the old remote head. The normal merge commit is
still blocked by unavailable locked native dependencies, and the broader
native, privacy, accessibility, audit and review blockers remain open.

A forced serial repository run against staged tree
`58e5ab3e53679236a73ac0564b47974e23e8c3b3` completed 22/22 Turbo tasks
with no cache (build, lint, test and typecheck); desktop reported 521 passing
files, 6,012 passing tests and 54 skipped tests. The evidence-document update
recording that result is not itself part of the tested tree. This does not run
the native bindings generator or validate the skipped integrations, packaged
IPC, SQLCipher, accessibility technology, translations, or the outstanding
reviews.

The support-bundle writer no longer copies non-UTF-8 logs as raw bytes: it
writes an omission marker and the Diagnostics dialog explains the omission.
Synthetic ZIP tests exercise the extracted production writer and sanitizer.
A follow-up rejects linked log leaves and unsafe archive names, reports logs
directory failures, stages output before replacement, and refuses a destination
inside the log directory. Isolated Linux tests and Windows/macOS cross-target
checks do not prove packaged command behavior, real OS destination-picker or
filesystem behavior, full redaction, root-directory race safety, crash cleanup,
or translation quality. Human privacy and language review remain outstanding. A
subsequent forced serial 22/22 Turbo run against tree
`cd479c454fed55885a51d06202af23f83b699a12` passed with 6,012 desktop tests
and 54 skipped; the documentation update recording this result is outside that
tree. It does not validate the native Tauri command or skipped integrations.

A subsequent forced run against staged tree
`19ab307fb8a141c92da0f5e66f20ad51729f3301` completed 22/22 Turbo tasks,
with 6,012 desktop tests passed and 54 skipped. The documentation and isolated
harness added to record and reproduce this evidence are outside that tree.
The native command still cannot be built locally with the locked offline
dependency set; isolated writer checks are not a substitute for the bindings
hook or packaged build. The standalone harness uses a separate lockfile. Its locked registry versions
and checksums now match the desktop lock, but the local `zlib-rs 0.6.9` source
was recovered from a vendor tree and its original package archive was not
independently checksum-verified; see the harness README.

After the `19ab307f` Turbo run, the log sanitizer changed again: legacy
`Received transcript:` records now redact the whole payload rather than just
a well-formed preview field. This closes reproduced truncated-preview and
extra-field leaks at the cost of dropping that record's length metadata. The
54-test isolated harness, Clippy, and Windows/macOS cross-target checks passed;
this still does not establish complete redaction or a packaged native build.

A subsequent dependency-recovery attempt retrieved eight missing registry
archives from GitHub-hosted Cargo caches and verified each complete archive's
SHA-256 against the desktop lock before unpacking into a temporary vendor
cache. They are not added to the repository. Forty-three locked registry
packages, including `age 0.11.5`, remain absent from that cache. This recovery
does not validate the reconstructed toolchain or remove the native build,
bindings, review, or platform blockers.

Five additional locked archives (`curve25519-dalek 4.1.3`,
`curve25519-dalek-derive 0.1.1`, `x25519-dalek 2.0.1`, `self_cell 1.3.0`
and `hybrid-array 0.4.10`) were subsequently recovered and checked against
the lock's SHA-256 values. Thirty-eight locked packages remain missing,
including `age`; the native generator and integration blockers persist.

Delete-account feedback no longer claims success when cleanup is uncertain or
recommends blind retry. This copy change does not reconcile an ambiguous native
clear, prove safe retry, or validate native account deletion; those remain open.

A later forced Turbo attempt was interrupted after 21/22 tasks while the
worktree was being refactored, so it is not a complete verification of the
current tree. The focused Delete Account suites, TypeScript and targeted
oxlint passed after that refactor; Fallow new-only also passed with inherited
warnings. A fresh full run and the native and review blockers remain necessary.

A fresh forced serial Turbo run subsequently passed 22/22 uncached tasks against
staged tree `adbf4241fa0b8387a11886d2c0302bea832c0d4e`: desktop reported 521
files and 6,015 tests passed, with two files and 54 tests skipped. This note
is outside that tree. The run does not include the native generator or resolve
any of the native, reconciliation, accessibility-review or hosted-check
blockers above.

A follow-up manual-style audit found that at 360 × 380 a live onboarding tip
covered Add Style. Its short-window size and keyboard scrolling are improved,
and the menu is named; see the interaction evidence. A further bounded-stack
and menu fallback addressed the reproduced CSS `zoom: 2` geometry in synthetic
Chromium. That surrogate does not establish native scaling, WebView container
query support, screen-reader behavior, or complete collision coverage; these
remain open before sign-off.

After the tip and manual-menu work, a forced serial Turbo run on staged tree
`9048b365d7085874645e236f12fe14f0d1d230a6` passed 22/22 uncached tasks.
Desktop reported 521 files and 6,018 tests passed, with two files and 54 tests
skipped. This documentation note is outside that tree; the native generator,
packaged integration, reconciliation and review blockers are unchanged.

Subsequent synthetic coexistence checks exposed and addressed squeezed or
offscreen onboarding and voice tips with scrollable stacks, including a
left-dock focus/scroll case. The forced 22/22 run above predates these changes;
the real prompt eligibility path, native scaling, assistive technology,
translations and potential editor overlap are still unverified.

A fresh forced serial Turbo run after the coexistence changes passed 22/22
uncached tasks on staged tree `65666327df0ab0863845d00300a35b0cea7ee6f6`.
Desktop reported 521 files and 6,019 tests passed, with two files and 54 tests
skipped. This documentation note is outside the verified tree. Native
bindings, packaged integration, reconciliation, current hosted checks and
human review remain open.

The upstream base advanced again to `b1aab5582b79554d8dee434a9e686e987e670d77` (after `eabacac`), adding the on-device writing engine and Local post-processing mode. Compared with the `07faa740` base currently being merged, it changes 153 paths, with 20 paths overlapping this staged patch, including all locale catalogs, Manual Add Style, settings state, and generated bindings. It has **not** been incorporated into the in-progress merge, and earlier verification does not cover its functionality or interactions. Finish the current merge with normal hooks, then integrate the actual latest base and revalidate the combined changes; do not infer a clean merge from the path comparison. The normal native generator remains blocked by missing locked crate archives. Hosted PR #454 still points to the old remote head `e69cb5a`; a fresh `gh pr view` returned mergeability `UNKNOWN`, and the historical two full-diff standards checks still failed. No approval or check is treated as current for the unpushed tree.

### Microphone preference rejection is not a settlement receipt

Synthetic action tests demonstrate both commit-then-reject and a detached late
commit that lands after an immediate recovery read and a later acknowledged save.
The latter is an adversarial mock, **not proof that packaged Tauri IPC can do
this**. Investigate the actual command/task lifetime and implement an ordered,
durable settlement protocol before treating a read or later success as proof of
settlement. Do not retry automatically. The dialog now warns that the result is
unconfirmed and later edits could be overwritten, and retains that warning for
its mounted lifetime across subsequent edits, successful saves, and close/reopen.
An older dialog session's rejection also warns the currently open session. This
is a limited disclosure, not reconciliation: restart/remount, other preference
writers and windows, durable state, and native task lifetime remain uncovered.

The focused suite passed 85 tests across nine files; TypeScript and targeted
oxlint passed. Synthetic Chromium at 360×380 and zoom 2 showed the beginning of
the new warning in all ten locales; the longer warning exceeds the dialog height
in several locales. In a German keyboard probe both ends were scrollable. This
does not establish native accessibility, actual device behavior or human
translation quality. A later acknowledged write intentionally does not clear
the warning or show an unqualified success in that dialog lifetime.

### Compact settings navigation and large zoom

The previous compact rail could occupy the entire available height at 360×380
and CSS zoom 1.5–2, leaving the settings reading pane with zero height. Merely
making the rail non-sticky did not fix the zero-height pane. Capping the rail
created a clipped nested navigation, so that prototype was not adopted.

The compact layout now lets the entire rail scroll above a full-height reading
pane; the wide layout retains its side rail. The pane height uses the named
size container's `cqh` units. Synthetic Chromium checks clicked the microphone
opener at zoom 1, 1.5 and 2 and checked all eight rail links could receive focus
and intersect the scrollport at zoom 2 for all ten browser locales. A search
result on another page navigated to and focused the microphone row at zoom 2.
A wide 1280×900 check confirmed the side-by-side layout and opener. Both themes
were checked at the three zoom levels. These are browser-preview observations,
not packaged Tauri, native WebKit, operating-system scaling or assistive
technology validation; the locale check does not assess translation quality.

Seven targeted suites passed 74 tests, TypeScript and targeted oxlint passed,
and the Fallow new-only gate passed against the older merged base `07faa740`.
The current upstream base, native bindings/build, and full verification of the
new tree remain outstanding.

The forced serial Turbo build, typecheck, lint and test run on staged tree
`08659a676ba490aaf04c7b1915fcbd9439ea0ae3` completed with 22/22 tasks. Desktop
reported 523 files and 6,031 tests passed, with two files and 54 tests skipped.
That tree precedes this documentation-only note and does not include the newer
base. It does not replace native or accessibility validation.

A normal merge-commit attempt ran the installed pre-commit hooks: staged
Prettier, oxlint and Rust formatting passed, but bindings generation failed
because the locked `age` crate was unavailable from the configured offline
vendor source. The merge remains uncommitted; the hooks were not bypassed.

A subsequent wheel probe found the inner collapsing-header scroller contained
overscroll, preventing a person using a wheel from returning to the compact
rail. The compact settings override now lets vertical scroll chain to the outer
rail; the wide layout retains containment. In synthetic Chromium at zoom 2,
upward wheel input at the page's top moved the outer scroll position from 276.5
to 26.5; before the override it stayed at 276.5. A wide Chromium check observed
containment still enabled. The settings and shared header suites passed 45
tests after this follow-up. Native touch and WebKit remain unverified. The full
Turbo result above predates this code change and must not be attributed to the
final tree.

The forced serial Turbo suite was repeated after the wheel follow-up on staged
tree `ae3cdb791c3e531fcc989abc8067eecb1e7e35c0`: 22/22 tasks passed, including
523 desktop test files and 6,031 passing tests; two files and 54 tests were
skipped. This note is documentation-only and not part of that tree. Preview
navigation also opened each of the eight settings pages at zoom 1 and 2 with a
nonzero reading scrollport; that observation does not cover all controls.

A later forced serial Turbo run on staged tree
`382f8c9c232be772f6648d083724bf7fa3df422f`, including the new discovery script,
passed 22/22 tasks. Desktop reported 524 files and 6,034 tests passed; two files
and 54 tests were skipped. The subsequent discovery documentation updates are
not part of that tree. The installed native bindings hook remains blocked and
the newer base remains unmerged.

### WebKitGTK compact-settings follow-up

The local WebKitWebDriver was recovered by providing an X display, software
rendering and the sandbox's missing schema/MIME data. On the current staged app
code, the checked-in [probe](../prototypes/webkit-settings-rail-probe.py) ran
against MiniBrowser/WebKitGTK 2.50.6 on Linux. Its requested 360×480 outer window
was clamped by MiniBrowser to 447×480 (the content viewport was 447×442). In
both themes, CSS zoom 1 and 2, each of the eight focused rail links intersected
the frame and Enter navigated to its corresponding page. At CSS zoom 2, a real
WebDriver wheel action over the inner scroller at its top moved the outer frame
from 243 to 43 in both themes. A keyboard-entered `microphone` search selected
the result, navigated from Account to Dictation, focused the microphone row,
and Enter opened the named dialog with focus inside. The search and opener
check ran once in the dark theme. The earlier failure to focus the result before
smooth scrolling settled was corrected by waiting before measuring; no assertion
was removed. These are preview results with synthetic CSS zoom and programmatic
initial focus, not touch, native Tauri/WKWebView, real OS scaling, screen reader,
or a test of every route's controls.

For compatibility context, the pinned MDN browser-compat data for
[container query length units](https://github.com/mdn/browser-compat-data/blob/69c382b1903d966b089004cf7b97a02b61c82a47/css/types/length.json)
records Safari support from version 16. The same dataset reports
[overscroll-behavior](https://github.com/mdn/browser-compat-data/blob/main/css/properties/overscroll-behavior.json)
from Safari 16 with a partial-implementation caveat for non-scrollable
containers. These tables do not establish behavior in the actual macOS 13.4
WKWebView, nor substitute for testing that minimum OS. The native/platform and
merge blockers remain open.

### Clear recovery marker and error-source ambiguity

A focused mocked test exposed a separate premature-release path in Clear local
data: if stopping a subsystem produced `Local data is already being cleared`,
the code first completed its mocked native wipe, then classified that later
error by its text as a native clear refusal. It removed the browser recovery
marker and released its clear owner even though subsystem cleanup remained
unconfirmed. The same text was also used to release the latch on a rejected
native clear call, without distinguishing another active operation. Both
regressions failed before the change.

The dialog no longer removes its marker or releases its clear lease based on
error text; once acquired, they remain in place through the failure. The two
cases and the pre-existing-marker case pass alongside clear, delete-account,
restore and gate tests (five files, 58 tests after the focus follow-up). TypeScript
and targeted oxlint passed. This is a conservative browser-side improvement: the real native command,
packaged IPC, process death, competing clear/restore and marker durability were
not exercised by these mocks. The current retry/restart path is **not** proven to
settle a detached or late original clear, and a retained marker is not a native
receipt. In particular, do not infer that a retry, a WebView reload, or an error
string proves prior destructive work has ended. A real cross-process settlement
and recovery design remains a blocker. No real clear or account deletion was run.

The same dialog's focused Clear action previously became natively disabled
while pending. It now remains focusable and `aria-disabled`, with the existing
synchronous in-flight guard rejecting duplicate activation. The compact footer
uses the backup shell's stacked-button fallback, and a focused action that is
clipped by the viewport or dialog paper is revealed after the busy stage replaces the form;
this does not move focus or scroll if focus was elsewhere. In intercepted
Chromium preview, the clear lease, subsystem stop and destructive invocation
were replaced by explicit fixture code before activation, and the invocation
was held then rejected. At 360 × 380 and 800 × 600, both themes and CSS zoom
1 and 2, the action kept focus and a computed 2px outline, blocked duplicate
Enter and Escape, and its center was hit-testable. In a 360 × 380 light/zoom-2
check of ten locales the center was hit-testable; a French check could scroll
with PageUp from the focused button to the progress status. The long French
button occupied 229.5 physical pixels vertically, so this is not an ideal compact
layout. The inspected [dark still](../assets/437-clear-focus/pending-dark-360-zoom2.png)
shows the preview-only eye control obscuring part of the action; the progress
status is above the visible area until scrolled. The checks are browser fixtures, not native clear, native scaling,
translated-copy review or assistive-technology validation.

### Latest remote state

The pull-request REST response reported historical base SHA `5efdb22f` while
`git ls-remote` and the branch API both reported the current base branch at
`b1aab558`; the branch ref, not the stale PR field, is the integration target.
The current staged merge still has `07faa740` as its only merge parent, and
`b1aab558` remains unintegrated. A read-only `merge-tree` of the committed HEAD
against that branch continued to report 15 conflicted paths; it does not include
the staged merge and is not a substitute for merging and revalidating it.

A subsequent forced serial Turbo build, typecheck, lint and test run completed
22/22 uncached tasks on staged tree `185fac3ed8345104598d14027429490606d4076f`.
Desktop reported 524 test files and 6,044 tests passed, with two files and 54
tests skipped. This documentation note is later than that tree; the run does
not include native binding generation, the unmerged newer base, packaged
behavior or screen-reader verification.

### Actual native-gate call-order counterexamples

A new [isolated harness](../prototypes/clear-gate-counterexample/) imports the
actual Rust local-data gate source. It models, but does not exercise Tauri
delivery of, two call orders: a delayed completion for clear A arriving after
clear B has marked itself ready, and a delayed clear arriving after a later
clear completed. In the first, the actual unparameterized completion consumed
B's readiness, invoked a synthetic marker-retirement closure and reopened native
writes; in the second, the actual gate accepted the later-arriving clear. These
are concrete properties of the current gate under the modeled call orders, not
proof those orders occur in the packaged transport or that real files were
removed.

An in-memory operation-ID/settlement sketch in that harness blocks those narrow
orders but exposes another modeled problem: a delayed old acknowledgement can
still cause an unscoped frontend to remove a later operation's shared browser
marker. The sketch is not wired into production and cannot survive restart or
coordinate multiple processes. A third direct gate test models a delayed duplicate completion for restore A
consuming restore B's pending flag and reopening writes; the surrounding backup
command's serialization and marker behavior, and reachability through it, are
not tested. Twenty-two tests passed (including 13 imported gate tests, three
actual-source counterexamples and six model tests), plus
Clippy and formatting under the reconstructed offline toolchain. A 64-pair race
passed ten extra repetitions; removing the model's completion identity check made
its corresponding test fail. This reinforces, rather than removes, the clear
reconciliation blocker: native and browser markers, completion ownership,
transport lifetime, recovery after restart, and all clear/restore producers need
a single verified protocol before safe retry can be claimed.

### Newer-base content integration in the staged worktree

The upstream change from `07faa74044d41c0600616aa3f5b73f6728436332` through
`b1aab5582b79554d8dee434a9e686e987e670d77` has been applied to the staged
worktree using a three-way patch. This is **content integration, not a completed
Git merge**: the in-progress merge still records `07faa740` as `MERGE_HEAD`, no
merge commit was created, and the remote PR remains conflicting. After the
current merge can be committed normally, incorporate the latest base as an
actual Git merge and recheck the result and ancestry.

The 153-path upstream change touched 18 paths already different in the staged
tree, including ten catalogs. The 135 previously untouched paths were checked
byte-for-byte and mode-for-mode against the incoming tree. The ten catalog
conflicts were resolved as key-wise three-way merges: there were no keys changed
incompatibly by both sides, and all ten resulting catalogs contain 1,690 keys.
The styles dialog keeps both the managed-status tooltip and the newer read-only
rule. The style picker retains its separate accessible edit menu while using
`isToneReadOnly`, so newly added local profiles stay selectable but cannot be
opened in the prompt editor. A regression test covers that combination.

After rebuilding the shared types and utilities packages, TypeScript passed.
Eleven focused desktop suites passed 265 tests, including local-profile settings,
style editor, selection, clear, preview and translation completeness. These
checks do not prove the new native migration, encrypted backup compatibility,
new local-style durability or native accessibility. The new feature adds more
surfaces and behavior to the outstanding individual audit; it does not retire any
of the earlier blockers. The normal commit hook still requires offline-unavailable
native crates, and generated bindings have not been independently regenerated.

The forced serial Turbo run on staged tree `b5b970484d42fad270b407c0a0186f510c264696` completed successfully: 22/22 tasks uncached, with 6,808 desktop tests passing and 54 skipped. This includes the newer-base content and the profile edit-menu regression, but not native binding generation. A separate [preferences integration experiment](../prototypes/preferences-integration/) subsequently exercised the actual Rust preferences model, queries, and migration SQL on synthetic in-memory SQLite. Its 17 tests, Clippy and formatting passed; a mutation of the local-profile bind failed its round-trip test. The harness does not exercise SQLCipher, the production migration ledger or strict-open path, disk reopen, IPC, backups, crashes, or packaged execution. These additional results do not remove the native or durable-recovery blockers.

### Local-style save uncertainty and compact feedback

A rejected local-profile preference write now leaves an accessible warning for
the lifetime of the renderer, including across editor unmount and subsequent
successful saves. It explicitly does not promise that a failed response means
no write occurred, or that a later write could not still arrive. When the
editor is hidden by closing the dialog or changing mode before rejection, a
snackbar also reports the uncertainty. Neither the warning nor its state is
cross-window or restart durable; this does not implement settlement or justify
a retry. Modeled tests exercise commit-then-reject and late completion, without
claiming the native transport exhibits either ordering.

Seven focused suites passed 136 tests after the hidden-editor change, with
TypeScript and targeted oxlint passing. Mutating the warning flag to false made
its persistence regression fail; restoring the implementation passed. Synthetic
Chromium tests exercised light/dark themes, compact sizes and CSS zoom, and all
ten locales at 360 × 380 with zoom 2: the alert received keyboard focus with a
2px outline and its containing dialog scrolled with PageDown. Several translated
warnings exceed the viewport height, and the preview eye overlay can cover part
of the content. This is not native scaling, screen reader, production WebKit or
translation-quality verification; translations require human review. React
`act` warnings are still present in the test logs.

A subsequent Fallow audit against `07faa74044d4` failed on two circular
imports among `user.utils`, `keyboard.utils` and `feature.utils`. All three
reported import edges are already present in that baseline; no conclusion about
runtime safety follows. The audit also reports inherited complexity and clone
findings and added suppression warnings. This run must not be reported as a pass.

The forced, uncached serial Turbo build, type checks, lint and tests completed
on staged tree `6e36f2fa043cf5faf4d1f61672a984ebc0fc63d1`: 22/22 tasks,
6,813 desktop tests passed and 54 skipped. This verification does not include
native binding generation, packaged execution, or the documentation-only
addition recording the result. The upstream branch still pointed to `b1aab558`
at the subsequent check; content integration remains distinct from Git ancestry.

### Breaking inherited shortcut utility cycles

The additional-language shortcut parsing and row projection now live in a
small module with only a type import of app state. `user.utils` imports it
directly; `keyboard.utils` re-exports the existing runtime helpers for their
callers. This removes the two circular-dependency findings rather than merely
suppressing them. A regression checks malformed/empty action names, row
projection and re-export identity. Six focused suites passed 148 tests; desktop
TypeScript and targeted oxlint passed. Fallow against both `07faa74044d4` and
`b1aab558` no longer reports dead-code/circular-dependency findings, but still
exits nonzero for complexity, duplication and diff-risk findings. Touching
`keyboard.utils` brings its existing `getPrettyKeyName` complexity into the
changed-file audit; this is not a new behavioral change or an audit pass.

The forced uncached serial Turbo build, type checks, lint and tests completed
on staged tree `274e0e7f8e51ebaa02cb4e8a31d62077ee753ed5`: 22/22 tasks,
6,814 desktop tests passed and 54 skipped. The tree does not include this
documentation-only result. Native build/bindings, production persistence and
accessibility, current-base Git ancestry, and required review remain open.

### Quality gate and later upstream retention change

The local-style card now shares one conditional around its custom fields and
delete action. The OpenAI-compatible picker uses the already-shared free-solo
model component, with an interaction test for typing, clearing, option
selection, disabled state and the existing German placeholder test. The slider
queue uses one shared state type rather than two duplicate declarations. Seven
focused suites passed 89 tests, TypeScript and targeted oxlint passed, and the
synthetic Chromium local-style warning matrix passed again. Fallow's default
new-only audit against `b1aab558` exited zero **with warnings**, not a clean
report: 63 complexity findings, seven clone groups and three suppression-risk
warnings remained. A forced uncached serial Turbo run of staged tree
`48bef9e6cfe0f1810cbfdb47c7c3e6b0a3151630` completed 22/22 tasks, with 6,815
desktop tests passed and 54 skipped.

During that verification the upstream branch advanced from `b1aab558` to
`b159328bbe1e0b44f39509b276327b2b3334a414`, adding a write-enforced History
retention window. Its 25-path content diff was applied using a three-way patch,
without conflicts. Twenty paths previously untouched by our staged tree match
the incoming blobs and modes; five overlap our work. This is **not Git ancestry
integration**, and the retained `MERGE_HEAD` is still the older base. Desktop
TypeScript and nine focused suites (167 tests) passed after the patch. Fallow
against the newer base exited zero with warnings. A forced uncached serial Turbo
run on content-integrated tree `f93705b287b09e8311ad478e1460a9ad4b4dfa8c`
completed 22/22 tasks, 6,831 desktop tests passed and 54 skipped. It does not
verify native binding generation, SQLite/SQLCipher behavior, actual file
removal, Tauri transport or packaging.

The retention change has a further undo/report ordering that needs a real
settlement design. The renderer captures protection IDs before the native write;
if a delete is scheduled afterward, undo can return true and restore its
snapshot before a delayed eviction report arrives, then the report removes that
row. An additional passing renderer-state test models this order explicitly; it
is a counterexample, **not a fix** and not proof that native IPC schedules the
order in production. The report-after-pending case covered upstream does not
cover undo-before-report. Preventing a misleading successful undo requires
coordinating retention ownership and settlement across all writers, undo,
transport errors and restart, rather than assuming a late report cannot happen.
No real History deletion or audio deletion was executed during verification.

A separate [retention source experiment](../prototypes/transcription-retention-integration/)
now extracts the actual native retention function and checked limit constant
into an in-memory SQLite harness with minimal stand-in tables. Seven tests and
Clippy pass. The tests exercise queue/row rollback, ordering, protection, existing
queue attempt counts and a stale captured protection list; mutating away the
queue insertion made the corresponding assertion fail, and the restored source
passed again. The stale-list test and the renderer undo/report model do not
establish actual IPC scheduling, production schema/SQLCipher behavior, audio
cleanup, crash durability, or a fix. All-protected rows can leave more than 20
rows until a subsequent unprotected pass, as explicitly exercised. The last
full Turbo run predates this test-only/documentation addition.

The same experiment now includes a separate native-reservation design sketch,
not a production implementation. Two serial-order tests and 20 competing
file-backed SQLite transaction pairs passed; five additional race runs passed
(100 more pairs). Removing the model's protection argument made its protection
test fail. Counterexamples also show that a replayed reservation is
indistinguishable from a missing row and an abandoned reservation persists
without cleanup. In total, 12 harness tests, Clippy and rustfmt passed. This
sketch does not solve operation identity, timeout/recovery, clear/restore,
late reports, IPC or UI settlement, and it is not evidence of packaged behavior.
A thirteenth harness test closes and reopens the model's file-backed database
normally and confirms an abandoned reservation survives and continues to
protect the row. This is not a process-crash or power-loss test.

A second test-only operation-identity model adds row/operation/epoch ownership,
terminal outcomes and serialized reservation/undo/delete. It demonstrates
idempotent replay, generation fencing and the two outcomes of competing undo
and modeled deletion; five additional 20-pair SQLite race runs passed. It also
shows two remaining counterexamples: prematurely collecting terminal records
allows a delayed duplicate to restart, and a later ordinary retention pass can
evict an undone row. Native fencing alone does not prevent a UI from accepting
a stale response if correlation ignores the epoch. Mutating away the epoch guard
fails its test. The full isolated harness now has 21 passing tests, Clippy and
formatting. It uses synthetic tables and delete operations, not the production
commands, audio queue, transport, recovery, clock or packaged database; it is
not a production solution or a durability proof.

### Assistant power-mode confirmation

The nested power-mode warning now explicitly associates its heading and the
full warning description with the dialog, and gives its scrollable text a
keyboard-focusable named region. A source-level audit found that an externally
closed parent could leave the warning open; the warning now closes with its
parent, and stale confirmation events after cancellation or parent closure are
rejected. This is a UI guard, not a claim that native tool permissions or command
execution were tested. The confirmation was not activated in browser testing.

At synthetic Chromium CSS zoom 2, the original 360 × 380 warning's actions
were below the 252px-tall paper, with only 20 CSS pixels of content height.
A compact container layout makes the whole warning scrollable. Eight light/dark,
size and zoom cases passed keyboard region scrolling, focus return on Escape,
a visible focus outline, and confirmation-button center hit-testing. At
360 × 380 and zoom 2, ten locales passed keyboard scrolling/focus and center
hit-testing; French's confirmation button was approximately 295px tall in a
332px paper. Text still requires scrolling and the preview eye overlay can
obscure content. These synthetic results do not prove native scaling, production
WebKit, touch, screen-reader behavior or translation quality.

Six focused suites passed 121 tests; TypeScript and targeted oxlint passed.
Mutation of either stale-event guard failed its regression, and the restored
implementation passed. A React TouchRipple `act` warning and jsdom canvas
warning remain in the test logs. Fallow against `b159328` returned zero with
warnings, not a clean report. The forced uncached serial Turbo run on staged tree
`ea9c681f07bb75fde0d5a4b8912ef2134c19120b` completed 22/22 tasks, with 6,836
desktop tests passing and 54 skipped. This documentation-only addition was not
part of that tree. All earlier native, durability, review and Git ancestry
blockers remain.

### Later base movement

The base advanced to `a58f914e1f6a8b0a55dfb3cf37f60761fbca9871` after the
run above. Its content delta from `b159328` was applied with a three-way index
patch, without conflicts; this is **not a merge or ancestry integration**. Of
28 incoming paths, 27 had been untouched and their staged content and modes
match the new base. The one overlap is `ListTile.tsx`: its existing focus and
hover behavior remains alongside the upstream intent-handler forwarding. A
new jsdom test exercises forwarding plus hover/focus affordances; together
with the confirmation and intent hook suites, 17 tests pass. Desktop
TypeScript, 27 WebDriver-tooling unit tests, 189 CI-script checks and seven
voice-AI API-root tests also pass. React act warnings remain. The full Turbo
run above predates this base-content patch; Rust/native behavior and actual
WebDriver operation were not verified by these unit checks.

### Blocked History delete feedback and a58f914 verification

A focused audit found that `scheduleTranscriptionDelete` used the optional
synchronous write gate: if clear or restore blocked the lease, it returned
normally without scheduling anything, and its caller announced removal and an
undo window. Scheduling now requires a lease and throws on refusal, so the
existing error path reports that scheduling failed instead of reporting success.
A red test first reproduced the silent refusal; tests now cover both modeled
clear and restore refusal, no queued/delete/state side effects, and the menu's
error instead of a success snackbar. Seven related suites passed 92 tests;
desktop TypeScript, targeted Prettier and oxlint passed. These tests do not
execute real destructive operations and do not fix the separate delayed
retention-report/undo race, ambiguous native delete outcomes, or prove durable
queue storage.

The upstream ListTile handler-forwarding change and this branch's clipped-title
focus behavior jointly exceeded Fallow's introduced-complexity gate. The content
component now chooses whether it owns a tab stop, preserving the distinct plain
and actionable row semantics. A jsdom test covers clipped plain text, actionable
row focus and forwarded hover/focus handlers; removing the plain-row condition
failed its regression. Fallow against `a58f914` then exited zero with warnings,
not a clean report. The first attempted full run on the new base content failed
on formatting in the new test; after formatting, an uncached serial Turbo run
on staged tree `13bdf299705339df1ed6357dd9207f63b41ca80d` passed 22/22 tasks
(6,863 desktop tests passed; 54 skipped). The delete and ListTile follow-up
changes above were made after that run. The base content remains applied by
patch, not ancestry; all native and merge blockers remain.

A subsequent forced, uncached serial Turbo run on staged tree
`e46568a98930ccd8f6862c42dd2ed5bd735a5b7e` included both follow-ups and
passed 22/22 tasks: 6,866 desktop tests passed and 54 were skipped. This
paragraph is documentation-only and was added after that run. A fresh base
check still identified `a58f914`, while PR #454's remote head remained
`e69cb5a` and GitHub reported `DIRTY`/`CONFLICTING`; GitHub's aggregate approval
is not evidence of current-head specialist reviews. No merge was performed.

### Audio-cache uncertainty at History write boundaries

A mocked IPC ordering exposed stale cached audio after a rejected create,
update, delete or retention purge: a read could complete while the mutation was
pending, and the rejection path left that entry cached. The repository now
invalidates the relevant ID in `finally` for update/delete and clears the cache
on an uncertain create/purge response, whose retention-affected IDs are not
available. A successful create also invalidates each reported eviction before
returning. Errors are still propagated unchanged. These are conservative cache
changes, not a determination of whether a native mutation committed.

Tests first failed on all four rejected-write orderings and on successful-create
retention eviction, then passed after the changes. They cover cached and pending
reads, original rejection identity, and preservation of unrelated cache entries
for single-row mutations. Eight related mocked suites passed 106 tests; desktop
TypeScript, targeted oxlint/Prettier and Fallow against `a58f914` passed (Fallow
still reports warnings). A separate mock counterexample shows the boundary of
this mitigation: a new read after rejection can cache old audio before a
hypothetical detached native mutation completes. It is unknown whether the real
Tauri transport permits that ordering. Cache invalidation does not settle writes,
repair the retention/undo race, prove deletion or provide durability/privacy
proof; no native or real audio deletion was executed.

### Unconfirmed History-create feedback

The create failure path advised “Please try again”, although a rejected response
cannot establish whether the native insert committed or is still running. Each
new dictation gets a new ID, so repetition could duplicate it. The UI now says
that saving could not be confirmed, the save may complete later, and repeating it
could create a duplicate. It does **not** claim a reread settles the operation.
The notice remains until dismissed in the current renderer; it does not survive a
reload and is not a durable recovery mechanism. Tests model rejection and a
later detached completion, assert no automatic retry, and check catalog lookup in
all ten locales. The translations are machine-authored and need human review.

A synthetic Chromium fixture using the real snackbar emitter and theme showed
the long notice overflowing above a 360 × 380 CSS-zoom-2 viewport. An opt-in
compact, keyboard-scrollable layout keeps this notice within the observed window
without changing ordinary snackbars; it remains open until closed. Light/dark,
360 × 380 and 800 × 600 at CSS zoom 1 and 2 passed focused scrolling, close
hit-testing, and an ordinary Undo action in the fixture. All ten locales in both
schemes at 360 × 380 zoom 2 fit the warning container and reached the text end
with End when scrolling was required. The [light before](../assets/437-history-warning-before-light-360-zoom2.png),
[light after](../assets/437-history-warning-after-light-360-zoom2.png),
[dark before](../assets/437-history-warning-before-dark-360-zoom2.png),
[dark after](../assets/437-history-warning-after-dark-360-zoom2.png) and
[keyboard recording](../assets/437-history-warning-keyboard-360-zoom2.gif)
show a fixture, not an actual failed native write. “Before” removes only the
compact-layout class from the new warning to expose the geometry, rather than
showing the old message. The fixture was removed after capture.

Limitations: the warning covers much of a short, zoomed window until dismissed;
text must be scrolled. In a synthetic two-toast stack, expanding the stack at
zoom 2 placed the older warning above the viewport while the newer toast was
present; it returned after the newer one was dismissed. This is not a complete
multi-toast, touch, screen-reader, OS scaling or native-WebKit audit. No Tauri
transport ordering or persistence was proven, and the warning cannot substitute
for a durable create/settlement protocol. The full forced Turbo run on staged
tree `5bb86cb3ab6efdbceeade328d5adaee8e8f89e5a` passed 22/22 tasks with
6,876 desktop tests passing and 54 skipped, before this warning change.

The subsequent forced, uncached serial Turbo run on staged tree
`6126369a01aee3b0a5b0c60ef25309595e7ad837` included the notice and passed 22/22
tasks: 6,889 desktop tests passed and 54 skipped. This documentation-only
paragraph was added afterward. Base `a58f914` remained unchanged at the next
remote check; PR #454 remained `DIRTY`/`CONFLICTING` at remote head `e69cb5a`.

### Theme-mode menu follow-up

The theme trigger now supplies a unique accessible name reference to its menu
and an `aria-controls` relationship while open. The tooltip interpolates the
localized choice rather than the English internal value; a French-catalog test
checks it against the selected menu item. Existing translations, including the
French translation of “Light”, were not independently reviewed. Two focused
suites passed five tests; desktop TypeScript and targeted oxlint passed.

An actual-component Chromium fixture with mocked native bridge, at 360 × 380
and 800 × 600 in both schemes and CSS zoom 1, verified the named menu, checked
radio, Home/ArrowDown/Enter selection, Escape, and trigger focus restoration.
The fixture was removed. At 360 × 380 with CSS zoom 2 applied to the document,
the menu measured x=322..598 and y=182..518, outside the viewport. This is an
unfixed synthetic CSS-zoom positioning problem, not evidence that OS scaling or
native WebView zoom behaves identically. A safe general MUI popover positioning
solution and validation on supported native environments remain open; no
screen-reader or native accessibility conclusion follows from this fixture.

The forced serial uncached Turbo run on staged tree
`0b8965e3989aebe3a37287caf03e629d2c45a02c` passed all 22 tasks; desktop
reported 6,891 passed and 54 skipped. The base remained `a58f914` at the
subsequent remote check, and PR #454 remained conflicting at head `e69cb5a`.
This verification does not establish native build, persistence or target-WebView
behavior and does not make the content-only base integration Git ancestry.

### Profile menu and compact editor

Individual inspection of `AppHeader` found that its only profile-dialog entry
point was hidden below the `sm` breakpoint. The header now retains a compact,
40 CSS-pixel avatar button there, with the existing localized “My profile”
label and title; larger widths retain the name and plan. The menu references
its trigger as its accessible name, opts into the existing compact menu fallback,
and waits for its closing transition before opening the profile dialog. A jsdom
regression checks the named relationship and focus handoff to a dialog fixture;
restoring the old immediate handoff fails that check.

At 360 × 380 and document CSS zoom 2, the actual profile editor's footer and the
nested discard confirmation were previously clipped or unreachable. The editor
now uses a scrollable compact layout with wrapping photo controls and stacked
footer actions. Its discard confirmation opts into a compact layout without
changing other confirmation dialogs. This is a tradeoff: in a very short window
only a portion of the editor is visible at once and users must scroll. It is not
a general solution for all popovers or nested dialogs.

An isolated Chromium fixture used the actual header, profile editor and shared
confirmation with a mocked native bridge and seeded account. In both schemes,
keyboard opening, Escape, profile Cancel and focus return passed at 360 × 380,
640 × 400 and 800 × 600 at CSS zoom 1; the 360 × 380 and 800 × 600 cases
also passed at CSS zoom 2. Eight editor cases covered entering a draft,
cancelling discard while retaining it, then discarding and returning focus.
All ten locale catalogs in both schemes passed that draft/discard flow at
360 × 380 and zoom 2. A separate synthetic PNG pick/remove check passed in both
schemes without saving. Seven focused suites passed 37 tests; desktop TypeScript
and targeted oxlint passed. These checks did not save a real profile or establish
native image-picker behavior, persistence, OS scaling, WebKit or screen-reader
behavior. Existing translations were not human-reviewed.

The isolated fixture's [light header before](../assets/437-profile-menu/before-light-360.png)
and [after](../assets/437-profile-menu/after-light-360.png),
[dark before](../assets/437-profile-menu/before-dark-360.png) and
[after](../assets/437-profile-menu/after-dark-360.png), and its
[light editor before](../assets/437-profile-menu/profile-before-light-360-zoom2.png),
[after](../assets/437-profile-menu/profile-after-light-360-zoom2.png) and
[scrolled footer](../assets/437-profile-menu/profile-footer-light-360-zoom2.png)
show simulated account state, not the full application. Dark editor stills and
menu stills are alongside them. The [keyboard recording](../assets/437-profile-menu/profile-keyboard-360-zoom2.gif)
shows an unsaved draft and discard in the fixture; it begins with programmatic
focus on the trigger and thereafter uses keyboard input. No real write ran.

The subsequent forced serial uncached Turbo run on staged tree
`2d95052e9c598f37fd61c3746abaf60e23f89206` passed all 22 tasks, including
6,892 desktop tests passed and 54 skipped. At the next remote check the base
remained `a58f914` and PR #454 was still conflicting at `e69cb5a`. This
paragraph is documentation-only; native and acceptance limitations above remain.

### Theme-menu compact follow-up

The synthetic CSS-zoom positioning failure recorded above has since been
addressed for this menu with the same bounded compact-viewport approach used
by selected shared menus; it is not a global MUI fix. At 360 × 380 and CSS
zoom 2 the paper is bounded but must scroll to reveal the last choice. In a
mock-bridge actual-component Chromium fixture, both themes at 360 × 380 and
800 × 600, zoom 1 and 2, passed focus, Home/ArrowDown/End, selection, Escape,
and focus return; a pointer-wheel check selected System in both themes at
360 × 380 zoom 2. All ten locale catalogs in both schemes passed the named
menu, End-to-System, selection and focus-return flow at that small size and
zoom. Two focused suites passed five tests; desktop TypeScript and targeted
oxlint passed. These are browser-fixture results, not native OS scaling,
WebKit, screen-reader, or theme-persistence verification.

The fixture's [light before](../assets/437-theme-menu/before-light-360-zoom2.png)
and [after](../assets/437-theme-menu/after-light-360-zoom2.png),
[dark before](../assets/437-theme-menu/before-dark-360-zoom2.png) and
[after](../assets/437-theme-menu/after-dark-360-zoom2.png), and the
[keyboard recording](../assets/437-theme-menu/keyboard-360-zoom2.gif) show the
same simulated viewport. The recording starts with programmatic trigger focus;
subsequent actions use the keyboard. The menu can cover neighboring controls
while open, and the scrollbar/last item is not fully visible until navigation.

The forced serial uncached Turbo run for staged tree
`8a6db7c9291221018fcde040ea2bf37886617b3d` passed all 22 tasks; desktop
reported 6,892 passed and 54 skipped. Base remained `a58f914`, and PR #454
remained conflicting at `e69cb5a` at the next remote check. This final paragraph
is documentation only; it does not establish native behavior or close the audit.

### Beta-channel confirmation and update-in-progress handoff

The beta opt-in confirmation was inspected separately from the generic
confirmation. In a 360 × 380 CSS-zoom-2 Chromium fixture its title, explanation
and actions were clipped. It now opts into the bounded, scrollable confirmation
layout. The explanation becomes the initial named focus region without scrolling
the title out of view; a user who already moved focus during entry is not
repositioned. The shared confirmation's new focus behavior is opt-in.

A second modeled state change exposed an unrelated lock-in: if an update began
downloading while the confirmation was open, `busy` blocked both Join and
Cancel, preventing dismissal for the duration. Join remains unavailable during
the update, the existing localized downloading/installing status is shown, and
Cancel and Escape remain available. The handler reads the current updater state
as well as using the synchronous pending-write guard, so a stale pre-render
click cannot start a channel change after an install begins. If the opener has
become disabled, focus falls back to the selected channel after the dialog
unmounts, unless the user has moved focus elsewhere. The same fallback covers
a pending confirmed save. This does not cancel, modify or restart an update.

With mocked native transport, Chromium checks covered light/dark, 360 × 380 and
800 × 600 at CSS zoom 1 and 2: keyboard reading, cancel, focus return, a held
preference write, and simulated download starting while the dialog was open.
The latter covered both Escape and pointer Cancel. All ten catalogs in both
schemes reached the end of the explanation with PageDown and cancelled at
360 × 380 zoom 2. Nine focused suites passed 92 tests, TypeScript and targeted
oxlint passed; Fallow against `a58f914` exited 0 with warnings (75 complexity
findings, nine clone groups, no dead-code findings). These are synthetic UI and
state checks, not evidence of real updater installation, durable channel saves,
network, native WebView, OS scaling or assistive technology. A rejected native
preference write can still have an uncertain outcome; this work does not solve
its settlement protocol.

The isolated fixture's [light before](../assets/437-update-channel/before-light-360-zoom2.png)
and [after](../assets/437-update-channel/after-light-360-zoom2.png),
[dark before](../assets/437-update-channel/before-dark-360-zoom2.png) and
[after](../assets/437-update-channel/after-dark-360-zoom2.png), and the
[keyboard recording](../assets/437-update-channel/keyboard-360-zoom2.gif) use
mocked state; the recording starts with programmatic focus and then uses the
keyboard, and cancels without changing the channel. Very small windows still
require scrolling to read and act. The current translations were not human
reviewed.

A subsequent forced serial uncached Turbo run on staged tree
`32e631423b16b944ae80b4966a90386f2e070d1e` passed all 22 tasks: 6,898 desktop
tests passed and 54 were skipped. The remote base remained `a58f914` and PR
#454 remained conflicting at `e69cb5a` on the following check. This paragraph
is documentation-only; native, ancestry, review and audit blockers remain.

### ElevenLabs keyterms consent at compact size

The provider-gated consent in Privacy & Data was checked on its actual page,
not inferred from the shared confirmation. At 360 × 380 with document CSS zoom
2, its title filled the paper and the 20% surcharge explanation and actions
were clipped. It now opts into the same bounded, whole-paper scrolling layout;
its existing independently focusable explanation and explicit consent behavior
are unchanged. At this size the content and actions do not fit at once and must
be scrolled.

A mocked-native Chromium fixture seeded a synthetic ElevenLabs provider and
opened the real page. In light/dark at 360 × 380 and 800 × 600, zoom 1 and 2,
keyboard navigation reached the explanation's end, Cancel returned focus to
the unchecked switch, and no preference write occurred. In separate confirmation
cases the fixture performed exactly one mocked preference write and displayed
the checked switch. At 360 × 380 zoom 2, all ten catalogs in both schemes
passed the read/cancel path and pointer hit-testing of the confirmation with a
single mocked write. The first synthetic confirmation attempt removed the row
because the fixture had seeded provider UI and preferences inconsistently; the
fixture was corrected to seed both, and no inference was made from that failure.
Five focused suites passed 33 tests; desktop TypeScript, targeted oxlint and
Fallow (warning verdict) passed. This does not demonstrate real ElevenLabs calls,
a native preference write or its durable/ambiguous outcome, real billing,
WebKit, OS scaling or screen-reader behavior. Translations were not human reviewed.

The fixture's [light before](../assets/437-keyterms-compact/before-light-360-zoom2.png)
and [after](../assets/437-keyterms-compact/after-light-360-zoom2.png),
[dark before](../assets/437-keyterms-compact/before-dark-360-zoom2.png) and
[after](../assets/437-keyterms-compact/after-dark-360-zoom2.png) show the actual
page with synthetic data. The [keyboard recording](../assets/437-keyterms-compact/keyboard-360-zoom2.gif)
starts with programmatic focus, then uses keyboard input and cancels; it makes
no preference write. This is a new capture, not a retroactive pass of the older
GIF whose OCR validation failed.

The forced serial uncached Turbo run on staged tree
`546f8d177eacd77693da4fbceb7a5b0c6f1b9f6b` passed all 22 tasks, including
6,899 desktop tests passed and 54 skipped. Base remained `a58f914` and PR #454
was still conflicting at `e69cb5a` on the following remote check. This paragraph
is documentation only; it does not close the native, ancestry, review or audit
blockers.

### Local Git ancestry integration

The earlier content-only state has now been committed locally. The pending
`07faa740` merge was recorded as `3673f07`, then the actual current base
`a58f914` was merged as `cc33723`. Git's automatic merge produced no changes
outside conflicted files; resolving the 22 conflicted paths to the previously
integrated versions yielded exactly the same tree
`9849814aa4cf6257fe92699cd8cf36f2c0d000bf` as before the merge. Thus the
recent full verification applies to the same code and assets (the successor to
verified `546f8d1` added only documentation), and `a58f914` is now a local
ancestor. This records the prior base-content resolutions; it is not an
independent new review of every resolution or native validation.

An ordinary push was attempted and **failed**: the pre-push hook reported a
missing or stale full-diff standards review, and its Rust gates could not find
`cargo` on the default PATH. Cached lint, type-check and tests passed in that
hook, but they do not replace the failed gates. The remote PR still has the old
head and its conflict status; the local merge has not been published. Do not
bypass the review or Rust gates, forge a receipt, or treat these local commits as
hosted checks. A trusted native toolchain/dependency set and an honest full-diff
review of the final head remain necessary. Earlier descriptions in this log
of pending Git ancestry describe the state at those earlier points, not the
current local graph.

### Input-permission confirmation at compact size

The System page's configure-input-permissions confirmation is a separate
privileged-action surface. With a synthetic Windows, macOS or Linux platform
and mocked bridge, the original shared dialog clipped the title and hid the
permission explanation and actions at 360 × 380 with CSS zoom 2. It now opts
into bounded whole-paper scrolling and initial focus on the named explanation.
The platform-specific copy and existing single-owner native setup behavior are
unchanged; users must scroll to reach the actions in the smallest test case.

In Chromium, 24 platform/theme/size/zoom combinations read to the end of the
explanation, canceled using the keyboard, returned focus to the trigger and
made no mocked setup call. At 360 × 380 and CSS zoom 2, all ten catalogs, three
platform-copy branches and both themes (60 cases) passed the same read/cancel
checks. Twelve separate pointer-confirmation cases made exactly one mocked call
returning cancelled. Three focused suites passed 14 tests, including the
existing in-flight single-owner tests and a new no-call-on-cancel test;
TypeScript, targeted oxlint and Fallow passed (Fallow warning verdict).
The [before light](../assets/437-input-permissions/before-light-360-zoom2.png),
[after light](../assets/437-input-permissions/after-light-360-zoom2.png),
[before dark](../assets/437-input-permissions/before-dark-360-zoom2.png), and
[after dark](../assets/437-input-permissions/after-dark-360-zoom2.png) captures
are of the real page with synthetic Windows copy and a mocked native bridge.
No actual system permissions or UAC requests were made. These observations do
not establish native platform behavior, real OS scaling, assistive-technology
behavior, or translation quality.

The subsequent forced serial uncached Turbo run on staged tree
`11502371692777a6b9d7967ed57149319411b56d` passed 22/22 tasks; desktop had
6,900 passing tests and 54 skipped. The remote base was still `a58f914` and
PR #454 still pointed to `e69cb5a` with conflicting mergeability at the next
check. This documentation-only update does not resolve native validation,
full-diff review, hosted checks or incomplete audit coverage.

### Nested style discard confirmations at synthetic zoom

The earlier create/edit style checks measured dialog bounds and overflow at
normal CSS scale. Rechecking the actual preview routes at 360 × 380 with CSS
zoom 2 exposed a missed defect: both nested discard dialogs reported fitting
bounds, yet the heading, warning or Cancel action was visibly clipped. The
create and edit discard confirmations now opt into bounded whole-paper
scrolling and a named, initially focused warning rather than autofocusing
Cancel below the warning. Enter on the warning does not discard; the user must
reach and activate Discard. These changes do not alter the separate delete
confirmations, which need their own zoom audit.

In the desktop preview using synthetic styles, keyboard tests read to the end
of the warning, canceled with the draft intact, reopened and discarded, and
checked the return to the correct trigger. The create flow passed this stronger
keyboard oracle in light at both 360 × 380 and 800 × 600 with CSS zoom 1/2,
and in dark at 360 × 380 with zoom 1/2. The edit flow passed it in both
schemes at 360 × 380 zoom 2. Broader initial preview checks also exercised
Escape, draft preservation, Discard and focus return at 360 × 380 and 800 × 600,
in both schemes at zoom 2, but only the narrower keyboard cases above checked
reaching the warning end. Two longer keyboard-matrix runs stalled loading the
preview before a case began; they are not counted as passing that case.

The [before/after captures](../assets/437-style-discard-zoom/) show synthetic
preview data. The preview-only eye and mock success toast can cover content;
the images are evidence of the layout state, not an unobstructed native view.
Four focused suites passed 51 tests; TypeScript, targeted oxlint, formatting,
and Fallow passed (warning verdict). The tests and preview do not establish
translations at zoom, real device scaling, assistive-technology behavior or
native persistence. No real style data was created or deleted. Full-diff and
native gates, the hosted PR, and remaining individual overlay instances remain
unresolved.

The forced serial uncached Turbo run for staged tree
`06fddb49f8f618032dfd71e54b79c0c097dd7b96` passed all 22 tasks; desktop had
6,900 passing tests and 54 skipped. The next remote check still showed base
`a58f914` and conflicting PR head `e69cb5a`. This documentation-only addition
does not establish native validation, a full-diff review, hosted checks, or
completion of the remaining overlay audit.

### Style deletion confirmations and focus after removal

The style row's Delete action and the editor's Delete button open separate
confirmations. In the actual Chromium desktop preview with synthetic styles,
both reproduced clipped warnings and actions at 360 × 380 with CSS zoom 2;
the parent bounds alone would not catch this. Each now uses compact scrolling
and initially focuses its named warning. The confirmation's busy/duplicate
and Escape guards remain in place. The smallest layout requires scrolling.

For each route, keyboard checks in both schemes at 360 × 380 and 800 × 600,
zoom 1 and 2, reached the end of the warning, canceled, preserved the row or
editor draft, and restored focus to the opener. In a separate component fixture,
all ten catalogs and both schemes at 360 × 380 zoom 2 reached the localized
warning end and canceled; the editor fixture wraps the actual confirmation in
a synthetic parent, whereas the row fixture renders the actual row and records
mock `tone_delete` invocations. These checks do not establish native scaling,
WebKit, screen-reader announcements, human translation quality or durable
storage. [Before/after screenshots](../assets/437-style-delete-zoom/) are from
the preview; its mock success toast and eye overlay obscure portions of some
captures. The eye is not a claim about packaged Tauri.

A separate synthetic keyboard-confirmation path exposed that deleting from the
editor removed the row and editor but left focus on `body`; deleting from the
row already chose a neighbouring style. The editor now captures the same
keyboard-only fallback before starting the delete and schedules it when the
operation settles, including when subsequent cleanup rejects after removal.
The helper refuses to move focus if the row remains or reappears, the page has
left, a user has moved focus, or a candidate is hidden/inert. The helper is a
no-op where the Styles list is not mounted. In mocked-preview light and dark
at zoom 2, confirming deletion of a synthetic style from either route removed
its row and returned keyboard focus to the adjacent Polished action. No real
user styles were deleted. Five focused suites passed 57 tests; a deliberate
removal of the restoration call made the dedicated integration test fail.
The integration uses a deferred mock for both successful completion and cleanup
rejection after the row disappears; other tests cover moved focus, failed or
reappearing rows and hidden/inert targets. This is a renderer focus fix, not
proof that a rejected native mutation has a known durable outcome. TypeScript,
targeted oxlint and Fallow passed (Fallow warning verdict).

The forced serial uncached Turbo run on staged tree
`5cb0d2f6194c55912a6fb4e6862f2c35883523e3` passed 22/22 tasks, including
6,905 desktop tests passed and 54 skipped. The next check still showed remote
base `a58f914` and conflicting PR head `e69cb5a`. This documentation-only
addition does not resolve the remaining audit, native verification, full-diff
review, or hosted check blockers.

### Audio readout fixture correction and current verification (2026-12-05)

The temporary post-keyboard readout assertion was not a valid reproduction of a
stale Audio dialog: both mocked preference actions resolved without changing
the controlled parent/store value, so the slider correctly synchronized back
to the old value after its save queue settled. The AudioDialog test now models
the successful action's store update and checks action payload, range value,
visible percentage and `aria-valuetext` together. Focused Vitest passed 3 files
and 14 tests; desktop lint, desktop TypeScript, WDIO TypeScript, targeted
Prettier and `git diff --check` passed afterward. The Node 24 preview build also
passed on the current source, with the existing Rollup externalization and
large-chunk warnings. An earlier mis-forwarded test command accidentally began
the full suite and timed out at the tool limit; it is not counted as a result.

This remains renderer/action simulation and preview-build evidence, not native
persistence. The corrected empty-History and Audio-dialog keyboard/focus
contracts passed in native WebKit WDIO; a subsequent exploratory native Add
term contract exercised replacement mode, labeled field entry, canceling and
confirming the unsaved-draft confirmation, and focus return to the Add trigger.
A further History Options-menu contract checked initial action focus,
End-to-Delete navigation, Escape dismissal, and focus return. The latest
complete run passed **8/8** contracts. This reused a recovered
exploratory debug Tauri executable with the current preview frontend; it did
not exercise a production package, real native preference persistence or audio
output. The separate continuation checkpoint and
`437-native-webdriver-smoke.md` record environment, individual interactions,
and limits. A current GitHub query reports PR #454 `OPEN`, hosted head
`e69cb5a4f3947249a7d16fb7dfea2728e0f50f03`, `DIRTY`, and an approval attached
to that old head. The exact-head standards receipt is still a placeholder; the
Fallow complexity warning and incomplete per-instance overlay audit remain.
No commit, push, or merge was made. Continue with evidence, not a receipt
substitution; retain the explicit authorization requirement for merging.
