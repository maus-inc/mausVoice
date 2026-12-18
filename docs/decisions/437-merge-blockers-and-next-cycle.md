# Issue #437: merge blockers and next-cycle brief

This is a working review and handoff, not a claim that the audit is complete. It
is written as the senior developer's direction to the next implementation cycle.
The detailed observations and their limits remain in
[overlay-interaction-evidence.md](overlay-interaction-evidence.md),
[overlay-naming-and-icons.md](overlay-naming-and-icons.md), and
[overlay-corner-ladder.md](overlay-corner-ladder.md). When a finding changes,
update the evidence and this brief; do not silently replace an uncertainty with
a passing claim.

## Decision: do not merge

As the senior developer, I would not merge [PR #454](https://github.com/maus-inc/mausVoice/pull/454)
yet. This decision is based on the incomplete acceptance criteria and stale
verification below, not a conclusion that every change is defective. Do not
merge without my explicit authorization, even after the gates pass.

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
change solely for styling.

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

A local change retains the draft and warns instead of silently closing after an unconfirmed write. It stops later batch items and blocks blind resubmission in the same dialog session. It does **not** provide atomic inserts, durable draft recovery or authoritative reconciliation of an ambiguous commit. Duplicate lines, concurrent edits/deletes, page loss and indefinite pending work remain material risks; the merge blocker remains open. The exact simulated tests and browser limitations are recorded in `overlay-interaction-evidence.md` and `437-overlay-audit-queue.md`.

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
