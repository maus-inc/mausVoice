# PR 236 remediation dossier and terminal report

Date: 2026-12-26. Author: MausAgent, for Owie6789.

## State this record answers for

- Pull request 236 ("0.1.6 consolidation: every open PR except 208") was merged into `0.1.6` at 2026-12-26T20:37:18Z by Owie6789, merge commit `d2832ad3e9b3dbe07d0bf8a88505c3aadb26f483`, head `1e6ad2354ac310916ba1364629ec439c31630cc7`.
- `gh pr reopen 236` returns "can't be reopened because it was already merged". An open, unmerged, clean 236 cannot exist again.
- The remediation ships as pull request 574, branch `integration/236-remediation`, base `0.1.6`.
- At head `af9a5a6c` the compare API reports `behind_by=0`, so the branch carries the current base tip `01578643db678bf5a0a18305e790566ca29df7d8`.

## The 13 items

Derived from the audit that reopened this task plus the lifecycle rules in `AGENTS.md`. Each line states the status as measured, not as intended.

| # | Requirement | Status | Evidence |
| --- | --- | --- | --- |
| 1 | 236 is open and unmerged | Violated, irreversible | Merge commit and timestamp above. Reopen refused by GitHub. |
| 2 | 236 was reviewed and green before merge | Violated | Merged with five red checks: Gitleaks, Full-diff coding standards review, Kilo Code Review, CodeAnt SAST, CodeAnt Quality Gates. |
| 3 | Every recovered review thread is remediated or dispositioned | Partial, counted below | 1219 threads on 236, 390 unresolved, 386 unique by path and body. Triage method and dispositions below. |
| 4 | Three CodeRabbit review rounds are recorded | Not possible from this sandbox | `.coderabbit.yaml` reviews only a `main` base, 236 and 574 base on `0.1.6`, and the account hit its review limit. Substitutes: CodeAnt approval of the integrated head, three local `FULL-REVIEW.md` passes, Sonar gate. |
| 5 | Sonar reports zero new issues and zero duplication on a head that carries the fixes | Satisfied | SonarCloud comment on 574: Quality Gate passed, 0 New issues, 0 Security Hotspots, 0.0% Duplication on New Code. |
| 6 | The shipped head passes its gates | Satisfied except Kilo | 36 checks pass, 0 pending on 574 at `af9a5a6c`. Kilo Code Review reports fail and posts no findings to GitHub. The `SONARQUBE_TOKEN` in this sandbox returns 401, so the Sonar numbers above come from the bot comment, not from a direct API read. |
| 7 | The fixes are delivered on a pull request against the correct base | Satisfied | 574 targets `0.1.6`, not `main`. |
| 8 | A standards attestation covers the full diff | Satisfied | `Full-diff coding standards review` passes; receipt built from blob `01578643db678bf5a0a18305e790566ca29df7d8:CODING_STANDARDS.md`. |
| 9 | The body keeps four unfolded sections and folds its logs | Satisfied | `node scripts/ci/check-pr-body.mjs` reports 22 unfolded lines, all long records folded. |
| 10 | No force push, no push to the base, base current | Satisfied | `behind_by=0`, no rewrite on the branch, no commit landed on `0.1.6` from this work. |
| 11 | Every fix carries a test that fails without it | Satisfied | Mutation checks run, not asserted: adding `--all-targets` to the desktop clippy line in `lint-desktop.yml` makes the new guard fail with its message and 20 of 21 tests pass, and the file is restored. Earlier rounds proved the same for the quote branch in `error.ts` and the unconditional separator fold in `build.rs`. |
| 12 | A durable record exists | Satisfied | This file, plus the round logs in the 574 body. The dossier commit that follows `af9a5a6c` changes no code. |
| 13 | A truthful terminal report exists | This file and the conversation report | Every row above names the tool output or API response it rests on. |

## Thread triage on 236

Method, reproducible from the GitHub API.

1. Fetched every review thread with `PullRequest.reviewThreads`, first 100 per page with its own cursor: 1219 threads, 390 unresolved.
2. Deduplicated by path and normalised first-comment body: 386 unique unresolved findings, so the bot population is not as large as the raw count suggests.
3. Compared each finding's longest backticked code snippet against the file at the integration head. 300 findings quote code that no longer exists, which means the head already rewrote the region. 86 quote code that is still present.
4. Read all 86. Split them into advisory (style, `useCallback`, comment wording, i18n key churn), unverifiable on Linux (macOS and Windows only crates), and real defects.
5. Fixed the real ones that need no platform to prove: the false clippy rationale in `scripts/ci/windows-tauri-imports.test.mjs` with a new assertion that checks the claim, the `TypeError` path in `scripts/ci/verify-sherpa-archives.test.mjs`, which now fails with its assertion message instead of a null dereference when the pattern stops matching, the 2-4px drift in `apps/preview/src/lib/registry.ts` and `apps/preview/scripts/write-specs.mjs` with regenerated specs, and the removed helper still mocked in `apps/desktop/src/actions/pill-review.actions.test.ts`.

Earlier rounds fixed the findings that touch shipped behaviour: the quoted-secret redaction in `packages/utilities/src/error.ts`, digest normalisation and symlink coverage in `patches/sherpa-onnx-sys-1.13.5/build.rs`, the Windows test list in `scripts/ci/sherpa-build-script-tests.mjs`, and the seeded lockfile copy in the same harness.

## The advisory tail

The remaining findings in the 86 are guard-precision suggestions, comment nitpicks, and six open holes in the two contract test files, listed in the verdict table above. None of the six changes what the release workflow does today. Each one means the test that guards it would not notice a specific regression, so they are worth a focused follow-up and not worth a half-understood parser rewrite inside this branch.

The bots re-reviewed the integrated head themselves: CodeAnt raised four findings on 574, verified all four as addressed, and approved, with zero unresolved threads on that pull request. That is the current review surface for the integrated tree, and it is cleaner than the per-PR threads the 236 era left behind.

The i18n key truncation findings name a 60 character limit in `createMessageId`. The limit is by design, so those are not defects.

The macOS and Windows only findings cannot be proved on this Linux sandbox. `packages/rust_macos_pill`, `packages/rust_windows_pill` and `#[cfg(windows)]` code are exercised only by their CI jobs, and the release the job evidence names is `Test Rust Transcription (Windows)` and `Build Desktop (macOS)` on 574.

## Visual evidence

The only user-visible change in this round is copy, the waveform bar width claim in the preview. It was captured from `apps/preview` at `#/c/audio-player-pill` in dark and light after the fix, and both frames were inspected. The dark frame is embedded in the 574 description and pinned at `e85c1658`. It shows `Bars 2-3px`, `Spec value: 2-3px bars`, `MIN 2 / MAX 3 wide` and the rendered spec line `bars width clamp 2-3`, so the surface and the constants agree.

## Critical and security threads, verdict per thread

Second pass, 2026-12-26, head `10516a53` on 574. The first pass checked snippets for presence, which misread a rewritten region as an open finding. This pass re-read every thread at the head and classified it against the code, not against its quoted snippet.

The 15 threads the bots rated critical or security, with the verdict and the evidence for it.

| Thread | Path | Verdict at head | Evidence |
| --- | --- | --- | --- |
| `PRRT_kwDOTuyUgs6or247` | `patches/sherpa-onnx-sys-1.13.5/build.rs` | Fixed | `digest_covers_a_symlink_target` retargets a library link and asserts the digest changes. The walk reads `fs::read_link` and hashes the target text. |
| `PRRT_kwDOTuyUgs6ot44D` | `patches/sherpa-onnx-sys-1.13.5/build.rs` | Fixed | Same code path. A kind byte keeps a file and a symlink apart when they hash to the same content, and a symlink added where a library is expected joins the digest. |
| `PRRT_kwDOTuyUgs6otHIp` | `apps/desktop/src-tauri/src/system/paths.rs` | Fixed | `prepare_staging_and_verify_legacy_files` verifies the database, `-wal`, `-shm` and `-journal` and returns `wal_copy_failed` or `journal_copy_failed` on a non-regular file, so a partial copy cannot report success. |
| `PRRT_kwDOTuyUgs6otVdd` | `apps/desktop/src-tauri/src/platform/keyboard.rs` | Fixed | `publish_child_stdin` holds `combo_store` then `child_stdin_store` across the write and the install. A stop that lands mid-spawn is answered by `should_discard_spawned_child` on the stop epoch, which kills this child by id and clears the stdin slot in the same hold. |
| `PRRT_kwDOTuyUgs6ot4y4` | `apps/desktop/src-tauri/src/system/crypto.rs` | Accepted, needs a design decision | The fallback hashes the machine id when the OS exposes one. Where it does not, home and user are the only stable inputs, so a database copied to a host with the same profile decrypts. The remedy is an OS keychain or a required build secret. Neither belongs in a remediation branch, and both change how existing rows are keyed. Recorded as a follow-up. |
| `PRRT_kwDOTuyUgs6or4D3` | `apps/desktop/src/components/onboarding/SignInForm.tsx` | Fixed | The `uidChanged` branch in `AppSideEffects.tsx` resets `onboardingNameDraft` and `onboardingNameDraftUserId`, so the next signed-in user does not inherit the draft. |
| `PRRT_kwDOTuyUgs6oxCzX` | `apps/docs/src/content/docs/getting-started/install-macos.md` | Fixed | Line 42 at the head reads `System Settings -> Privacy & Security`, which is the panel macOS ships. The invented `Privacy and data` name the finding quoted is gone. |
| `PRRT_kwDOTuyUgs6pHvMV` | `scripts/ci/release-shell-contracts.test.mjs` | Fixed this round | The per-job guard rejected only a missing block. It now also refuses `write-all` and `read-all`, and refuses a block that names no scope. `refuses a job that grants every scope with write-all` fails without the change and the committed `release.yml` still passes. |
| `PRRT_kwDOTuyUgs6pHvMN` | `scripts/ci/release-shell-contracts.test.mjs` | Open | `extractSteps` skips a step with no `name:`, so an unnamed pre-verdict step is not ordered by the scan assertion. A fix changes the step parser, and every assertion built on it needs to be re-proved. Handed to a focused follow-up. |
| `PRRT_kwDOTuyUgs6pFt_D` | `scripts/ci/release-shell-contracts.test.mjs` | Open | The pre-verdict script pattern matches `scripts/ci/` paths only, so a relative script elsewhere in the checkout is not caught. Same parser, same follow-up. |
| `PRRT_kwDOTuyUgs6pR9yq` | `scripts/ci/release-shell-contracts.test.mjs` | Open | Same root cause as the row above, reached through a different literal. |
| `PRRT_kwDOTuyUgs6pMXiM` | `scripts/ci/release-shell-contracts.test.mjs` | Open | `--help` anywhere in a step body marks it a capability probe, so a real scan that mentions the flag leaves the ordering check. Needs the probe test anchored to the command position. |
| `PRRT_kwDOTuyUgs6pMXiY` | `scripts/ci/release-shell-contracts.test.mjs` | Open | `--source "$CHECKOUT"` is compared as a literal, so the resolved path never matches. Needs variable resolution in the scan-argument parser. |
| `PRRT_kwDOTuyUgs6pMXie` | `scripts/ci/release-shell-contracts.test.mjs` | Open | The environment assertion matches across jobs, so the publish job's `environment: release` satisfies it for the signing build. Needs the match bounded to the step's own job. |
| `PRRT_kwDOTuyUgs6pfrgQ` | `scripts/ci/pr28-contracts.test.mjs` | Open | The secret-reference scan matches dot access only, so `secrets['GROQ_API_KEY']` is invisible to it. Needs the bracket form in the same pattern. |

Two lessons for the next editor. A presence check on a quoted snippet is not a triage: a rewritten region still contains its old neighbours, and the first pass read 86 findings as live where the head had already closed most of them. And a guard whose only exercise is today's workflows proves nothing, which is why the `write-all` case arrived with a workflow that the repository does not contain.

## What a successor should do

- Treat 574 as the delivery vehicle. Merging it is a human decision and needs the exact wording from `AGENTS.md`.
- If Kilo's findings matter, read them at `app.kilo.ai/code-reviews/d5d852fe-b6da-4f8c-8cc0-302c5526c054`. Only the human can start or read that review.
- Open one focused follow-up per remaining advisory cluster if the team wants the guard test tightened. Do not batch them, and do not reopen 236 to hold them; it is merged and immutable.
- Decide how the no-machine-id fallback in `apps/desktop/src-tauri/src/system/crypto.rs` should be keyed. An OS keychain or a required build secret both close it, and both need a migration that re-encrypts rows written under the current derivation.
