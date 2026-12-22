# Overlay audit queue: source discovery snapshot

This is a **queue**, not a completed interaction audit. Its initial textual-candidate
table was captured at local head `91b71bd`; it may include imports, type mentions
and shared implementations rather than separate runtime surfaces. It omits
other extensions and conditional routes hidden behind abstractions. The separate
[expanded TypeScript candidate snapshot](437-overlay-expanded-discovery.md) was
refreshed from the current local tree and now reports 174 syntactic candidates in
85 files across 736 non-test TS/TSX files. Reconcile both sources with the issue,
shared selects, custom overlays and actual routes before claiming completeness.
A row can contain several instances; create per-instance evidence before closing it.

Discovery expressions: MUI opening tags `Dialog`, `Popover`, `Popper`, `Menu`,
`Tooltip`, and references to `MenuPopoverBuilder`, `ContextMenu`, `ConfirmDialog`,
`ConditionalTooltip`, `StatusTooltip`, and `ToolParamsTooltip`. Test, spec and
story filenames were excluded. This does not replace a JSX-aware search.

**Status for every row:** not yet reconciled as a complete individual audit.
Some scenarios have already been observed and documented in
[the interaction evidence](overlay-interaction-evidence.md); consult that record
before retesting, but do not upgrade partial, synthetic or shared-component
evidence to an individual complete result.

| Candidate file | Textual markers |
| --- | --- |
| `apps/desktop/src/components/chats/ChatMessageBubble.tsx` | ContextMenu |
| `apps/desktop/src/components/chats/ChatMessageContent.tsx` | ContextMenu |
| `apps/desktop/src/components/chats/ConversationListItem.tsx` | MenuPopoverBuilder, ContextMenu |
| `apps/desktop/src/components/common/BusyButtonLabel.tsx` | ConfirmDialog |
| `apps/desktop/src/components/common/ConditionalTooltip.tsx` | Tooltip, ConditionalTooltip |
| `apps/desktop/src/components/common/ConfirmDialog.tsx` | Dialog, ConfirmDialog |
| `apps/desktop/src/components/common/ContextMenu.tsx` | ContextMenu |
| `apps/desktop/src/components/common/ContextMenuSurface.tsx` | ContextMenu |
| `apps/desktop/src/components/common/MenuPopover.tsx` | Popover, MenuPopoverBuilder |
| `apps/desktop/src/components/common/OverflowTypography.tsx` | Tooltip |
| `apps/desktop/src/components/common/PromptLeave.tsx` | Dialog |
| `apps/desktop/src/components/common/Section.tsx` | Tooltip |
| `apps/desktop/src/components/common/StatusTooltip.tsx` | Tooltip, StatusTooltip |
| `apps/desktop/src/components/common/ToolParamsTooltip.tsx` | Popover, ToolParamsTooltip |
| `apps/desktop/src/components/common/ToolPermissionPrompt.tsx` | ToolParamsTooltip |
| `apps/desktop/src/components/common/useContextMenu.tsx` | ContextMenu |
| `apps/desktop/src/components/composer/ComposerPage.tsx` | ContextMenu |
| `apps/desktop/src/components/dashboard/FeatureReleaseDialog.tsx` | Dialog |
| `apps/desktop/src/components/dashboard/PermissionsDialog.tsx` | Dialog |
| `apps/desktop/src/components/dictionary/AddTermDialog.tsx` | Dialog, ConfirmDialog (partial compact-preview evidence: [437-add-term-compact-evidence.md](437-add-term-compact-evidence.md); row remains open) |
| `apps/desktop/src/components/dictionary/DictionaryRow.tsx` | ContextMenu |
| `apps/desktop/src/components/dictionary/DictionaryRowActions.tsx` | StatusTooltip |
| `apps/desktop/src/components/home/ActivityHeatmap.tsx` | Tooltip |
| `apps/desktop/src/components/home/GettingStartedList.tsx` | Tooltip |
| `apps/desktop/src/components/home/HomeAnalyticsGrid.tsx` | Tooltip |
| `apps/desktop/src/components/onboarding/PersonalCredentialsForm.tsx` | ConfirmDialog |
| `apps/desktop/src/components/onboarding/SignInAccountStep.tsx` | Dialog, ConfirmDialog |
| `apps/desktop/src/components/onboarding/SignInNameStep.tsx` | ContextMenu |
| `apps/desktop/src/components/onboarding/TutorialForm.tsx` | ContextMenu |
| `apps/desktop/src/components/root/ChangelogDialog.tsx` | Dialog |
| `apps/desktop/src/components/root/ElevationDeclinedDialog.tsx` | Dialog |
| `apps/desktop/src/components/root/GpuMigrationDialog.tsx` | Dialog |
| `apps/desktop/src/components/root/Header.tsx` | MenuPopoverBuilder |
| `apps/desktop/src/components/root/Root.tsx` | ContextMenu |
| `apps/desktop/src/components/root/SenderReceiverChip.tsx` | Tooltip |
| `apps/desktop/src/components/root/ThemeModeToggle.tsx` | Menu |
| `apps/desktop/src/components/root/UpdateDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/AIAgentModeDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/AIPostProcessingDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/AITranscriptionDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/ApiKeyList.tsx` | Tooltip, Dialog |
| `apps/desktop/src/components/settings/AppKeybindingsDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/AudioDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/ChangePasswordDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/ClearLocalDataDialog.tsx` | Dialog, ContextMenu |
| `apps/desktop/src/components/settings/DeleteAccountDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/DiagnosticsDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/DictationLanguageDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/MicrophoneDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/MultiDeviceDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/ProfileDialog.tsx` | Dialog, ConfirmDialog |
| `apps/desktop/src/components/settings/ProviderFormFields.tsx` | Tooltip |
| `apps/desktop/src/components/settings/SettingSummaryRow.tsx` | ConditionalTooltip |
| `apps/desktop/src/components/settings/ShortcutsDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/StyleHotkeysDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/UpdateChannelSetting.tsx` | ConfirmDialog |
| `apps/desktop/src/components/settings/pages/PrivacyDataSettingsPage.tsx` | ConfirmDialog |
| `apps/desktop/src/components/settings/pages/SystemSettingsPage.tsx` | ConfirmDialog |
| `apps/desktop/src/components/styling/AppStylingRow.tsx` | MenuPopoverBuilder |
| `apps/desktop/src/components/styling/ManualAddStyle.tsx` | Tooltip, MenuPopoverBuilder |
| `apps/desktop/src/components/styling/ManualStylingRow.tsx` | ContextMenu, ConfirmDialog, StatusTooltip, MenuPopoverBuilder |
| `apps/desktop/src/components/styling/StylingDialog.tsx` | Dialog, Tooltip, StatusTooltip |
| `apps/desktop/src/components/tones/ToneBasicsFields.tsx` | ContextMenu |
| `apps/desktop/src/components/tones/ToneCreateDiscard.tsx` | ConfirmDialog |
| `apps/desktop/src/components/tones/ToneCreateWizard.tsx` | Dialog |
| `apps/desktop/src/components/tones/ToneEditConfirmations.tsx` | ConfirmDialog |
| `apps/desktop/src/components/tones/ToneEditForm.tsx` | Dialog |
| `apps/desktop/src/components/tones/ToneSelect.tsx` | Tooltip |
| `apps/desktop/src/components/transcriptions/RetranscribeDialog.tsx` | Dialog |
| `apps/desktop/src/components/transcriptions/TranscriptRow.tsx` | ContextMenu |
| `apps/desktop/src/components/transcriptions/TranscriptionDetailsDialog.tsx` | Dialog |
| `apps/desktop/src/components/transcriptions/TranscriptionOptionsMenu.tsx` | Tooltip, ContextMenu, MenuPopoverBuilder (partial History Options-menu evidence: [437-history-menu-compact-evidence.md](437-history-menu-compact-evidence.md); row remains open) |
| `apps/desktop/src/components/transcriptions/TranscriptionsPage.tsx` | Dialog (partial compact Import audio evidence: [437-import-audio-compact-evidence.md](437-import-audio-compact-evidence.md); row remains open) |
| `apps/desktop/src/preview/PreviewRoot.tsx` | Tooltip, ContextMenu |

## Completion ledger required for each runtime instance

Record trigger/route and task; default, loading, empty, selected, disabled, error,
retry and success states where applicable; all controls and long content; pointer,
keyboard, Escape, focus, dismissal and return; name/description; light/dark, small
windows and scaling; visible outcome and persistence boundary; finding, fix, test,
screenshots/GIF, environment, and any explicit not-applicable or blocked reason.
Link to a dated, versioned observation rather than marking a row complete from
source text alone.

## First candidate reconciliation: `common/Section.tsx`

Source inspection found a blocked-state tooltip attached to a wrapper whose
reason is otherwise hover-dependent, and an enabled toggle rendered as a
clickable `Box`. These warrant keyboard and disabled-state investigation **if
the component is reachable**; source inspection alone is not a reproduced
product defect. At the snapshot above, `rg -n '\bSection\b' apps/desktop/src`
returned only its export in `common/Section.tsx`, with no direct reference in
that source tree. A workspace search found an actual consumer in the component
catalogue: `apps/preview/src/demos/layout.tsx` renders both enabled and blocked
examples. The preview registry and generated specs also refer to it. Those are
catalogue usages, not evidence of a reachable desktop route. The search cannot
exclude dynamic or generated imports; check the build graph before treating it
as unused. Do not modify or delete it just to close the queue. Audit the catalogue
instance separately, and if a desktop caller exists, reproduce that instance's
actual pointer and keyboard behavior before deciding on a fix.

In the component catalogue at `/#/c/layout`, a Chromium pointer check at
360 × 380 and 800 × 600 with `mui-mode` set before load and the resulting scheme
asserted found that hovering the blocked Cloud sync example showed “Requires Pro”
in both light and dark. The corresponding wrapper had no `tabindex` and no
focusable descendants in this fixture, so the visible explanation is not
reachable through that wrapper by normal tab navigation. This is a catalogue
observation, not proof that a desktop user encounters it. The dark 360px
screenshot was inspected; the dimmed section text was difficult to read. No
screen reader, touch, keyboard traversal, desktop route or actual plan gating
was tested. The 30%-opacity treatment and pointer-only reason should be evaluated
against the intended semantics and real caller before modifying the component.

## Add term save boundary: investigation queue

**Historical investigation at the queue snapshot, not the current implementation:**
subsequent work added an atomic batch, generation fencing and an uncertain-save
warning. It did not add durable reconciliation or draft recovery. See the later
[merge-blocker assessment](437-merge-blockers-and-next-cycle.md) and
[interaction evidence](overlay-interaction-evidence.md) before relying on the
implementation details below.

At the time this queue row was first recorded, the page issued independent
inserts and closed without awaiting them; that is historical behavior, not the
current Add term glossary path. The current Add term dialog sends all glossary
lines through one generation-fenced native batch and updates the list only after
the batch response. Replacement mode and the separate `createGlossaryTerms`
paths (auto-learn, selected-text hotkey and edit-watch proposals) still use
individual inserts. See the later [batch-wiring and uncertainty evidence](overlay-interaction-evidence.md#dictionary-glossary-batch-wired-supersedes-earlier-separate-insert-observations).

The batch transaction prevents partial commits when an insert fails before
commit, but a lost response after commit still leaves the renderer uncertain.
There is no durable operation identity or authoritative result reconciliation;
a refresh can race a delayed write, and the copyable draft is only in memory.
The `term_create` command remains a single-row insert for the separate paths.
These boundaries are source-traced and covered by mock, preview and isolated
SQLite tests, not by a trusted packaged native fault-injection run.

Required follow-up remains: distinguish a pre-commit rollback from a committed
batch whose response is lost; make any retry safe without duplicating identical
terms; handle clear, dismissal, a hung native invocation, and edits/deletes that
race the uncertain result; and verify reload reads the exact producer's data.
The native transaction tests, generation fencing and preview parity are useful
evidence, but they do not supply durable reconciliation, crash/power-loss
coverage, packaged IPC, or migration/backward-compatibility proof. Do not infer
merge readiness from the atomic transaction alone.

Required discriminating scenarios include: one item succeeds and the next
fails; an insert commits but the response fails; the list/reconciliation read
also fails; a user retries without duplicating successes; duplicate input lines
remain distinct if intended; a late result arrives after dismissal or data clear;
user edits or deletes a saved item before a late callback; and a subsequent reload
reads exactly the data that the producer wrote. Verify pending focus, duplicate
submission guards, error wording, keyboard dismissal and draft recovery in both
themes and small windows. Mocked repository tests and native SQLite tests answer
different questions; retain both and document remaining platform limitations.

A follow-up Chromium preview probe confirmed the same visible partial-failure
sequence in verified light/dark at 360 × 380 and 800 × 600, using a temporary
preview-only failure on the second synthetic term. See the interaction evidence
for screenshots and limits. The injection was restored and the served module
checked afterwards. This strengthens reproduction but does not decide the safe
persistence contract or constitute a fix.

#### Additional style picker finding

The default and per-app style selectors lacked purpose-specific accessible names. A focused fix now associates the visible default label and supplies localized per-app labels to both combobox and listbox. See `overlay-interaction-evidence.md` and `docs/assets/437-style-picker-name/` for the synthetic preview before/after and its limits. Do not mark the overall picker audit complete: native/screen-reader behavior, duplicate and long app names, localized visual rendering, and remaining interaction states still require examination.

#### Style picker create and edit audit

“New style” did not respond in the per-app Chromium fixture because a wrapper swallowed MUI Select's injected props. The direct-child fix and limited keyboard/pointer evidence are recorded in `overlay-interaction-evidence.md`. Separately, a nested edit button was not reached by Tab. The later independent-edit-menu follow-up removed the nested button and checked keyboard and pointer flows, focus return and unchanged selection in synthetic preview. See “Independent editing action for writing styles” in the interaction evidence. Native WebKit, screen-reader announcements, real persistence and localized/duplicate names remain unverified, so this is not a completed picker audit.

#### Add term transaction and remaining reconciliation work

The Add term producer now sends glossary lines as one atomic SQLite batch, and the dialog awaits the result and retains a copyable in-memory draft with a warning when the response is unconfirmed. The batch is generation-fenced and the list is published only after a confirmed response; duplicate lines retain distinct generated IDs. A real pre-commit failure rolls the transaction back, but a lost response after commit can leave all rows saved while the UI still warns. There is no durable operation identity, authoritative reconciliation, durable draft, or safe automatic retry, so the merge blocker remains open. Focused JS/preview tests, isolated SQLite rollback/reopen tests, and process-termination checks are recorded in `overlay-interaction-evidence.md`; they do not prove packaged Tauri/SQLCipher behavior or power-loss recovery. A hung invocation still holds the local-data write lease and can delay clear. Continue with late-result, clear, draft recovery and retry-safe reconciliation design; do not offer blind retry or mark the issue complete based on the mitigation.

#### Microphone settings at extreme effective zoom

The microphone dialog's limited compact and focusable-scroll-region follow-up is documented in `overlay-interaction-evidence.md`. The refresh error deliberately remains partly hidden if revealing it would scroll its focused action away. At 360 × 380 with CSS zoom 2 applied before opening, Chromium preview's settings navigation rail intercepted the microphone opener. Investigate the settings layout and a usable focus/feedback design at extreme effective sizes; verify actual target WebViews, native scaling and assistive technology. The post-open zoom checks are not proof that the user can reach this dialog at that scale.

A preview-only CSS experiment capped the settings rail at 35% of the split height and made the microphone opener clickable at this size, but the inspected result showed only part of the search field and a very small reading area. It was not shipped or accepted as a fix; navigation discoverability, keyboard focus visibility and an actual compact-layout design need evaluation across routes and locales.

A further request-intercepted preview probe selected a draft microphone and forced the preference write to reject before calling the real action. At 360 × 380 with CSS zoom 2 applied after opening, the save error was far outside the visible paper in both themes, while focus remained on Save. In the light case the paper was scrolled to the footer and the alert was above it; in the dark case the paper was at the top and the focused Save and alert were outside its visible portion. The [light screenshot](../assets/437-microphone-refresh/save-error-light-360-zoom-2.png) records one run. At zoom 1 the same injected error was inside the content viewport in both themes. At that point this compact-save feedback/focus issue was **not fixed** by the refresh-error change: the save feedback helper assumes the content itself is the scrollport, whereas the narrow fallback makes the paper the scrollport. Design and test a solution that keeps the action and feedback discoverable without stealing focus or blindly retrying an uncertain write. Verify pending, rejection, success, moved focus, device changes, locales, scaling and target WebViews; the synthetic rejection is not evidence about native persistence.

A subsequent save-feedback follow-up moved the single result beside the actions and added focus-preserving, bounded reveal behavior. See `overlay-interaction-evidence.md` for the synthetic English and ten-locale checks and limitations. German feedback at zoom 2 still requires scrolling; real persistence, assistive technology, native scaling and the separate settings-opener problem remain unverified.

A later compact-layout follow-up replaces the rail-cap prototype: the compact
rail scrolls above a full-height reading pane, and inner-wheel scroll chains back
to it. In Chromium preview the microphone opener worked at zoom 1, 1.5 and 2 at
360 × 380; all eight navigation links could be focused at zoom 2 in ten locales,
and all eight settings pages had nonzero reading scrollports at zoom 1 and 2.
This resolves only that synthetic reachability reproduction. Native WebViews,
OS scaling, screen readers, touch, and complete individual overlay audits remain
open; see `437-merge-blockers-and-next-cycle.md` for the limits and test run.

#### Expanded source discovery

The reproducible TypeScript parser at `apps/desktop/scripts/overlay-discovery.mjs`
now scans `.ts` and `.tsx`, recognizes named import aliases and MUI namespaces,
recognizes React `createElement` and literal dialog roles, and includes selected
custom wrapper names. The [expanded snapshot](437-overlay-expanded-discovery.md)
now contains 174 syntactic candidates in 85 files across 736 source files. It
includes false positives and multiple layers of some surfaces, and still misses
dynamic or differently named overlays. It is a triage aid, not the complete
inventory required by the issue or proof of individual inspection. The desktop scripts suite passed 92 tests in
11 files, including the scanner's fixtures; targeted oxlint and the Fallow
new-only gate passed. A subsequent full Turbo run included the scanner; the
exact tested tree and skips are recorded in `437-merge-blockers-and-next-cycle.md`.
