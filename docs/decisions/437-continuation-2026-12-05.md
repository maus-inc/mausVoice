# Issue #437 continuation checkpoint (2026-12-05)

This checkpoint does not claim issue completion or PR readiness.

## Audio slider readout mismatch re-evaluated

The temporary AudioDialog assertion that observed `35%`/`100%` after the action callback used mocked actions that only returned resolved promises; they did not update the parent store values. Once `ElasticSlider`'s commit queue settled, the unchanged controlled props correctly resynchronized the displayed values. This was a test-fixture omission, not evidence that the actual successful action left the readout stale. The regression test now simulates each successful action updating the corresponding user/preferences store and checks the exact action payload, controlled range value, adjacent visible percentage and `aria-valuetext` together (`0.4` / `40%`; `0.95` / `95%`).

Corrected focused Vitest command:

`pnpm --filter desktop exec vitest run src/components/settings/AudioDialog.test.tsx src/components/common/ElasticSlider.commit.test.tsx src/components/common/SettingSlider.test.tsx`

Result: **3 files / 14 tests passed**. The other tested logic is still a store/action simulation; previous Chromium preview evidence on the actual dialog and real slider component found the displayed and accessible percentages matched after keyboard and pointer interactions. No native persistence claim follows.

An initial command using the package test script forwarded its positional arguments incorrectly and started the full suite; it hit the 180-second tool limit while tests were still printing successful results. It is not counted as a completed run. The direct Vitest command above is the valid focused result.

## MUI Select popup listbox names — 2026-12-05

A pass over the 18 direct MUI Select tags found that names on the trigger were
not always passed to the opened listbox. In installed MUI 9.3.1, `aria-label`
is applied to the `role="combobox"`, while `role="listbox"` receives only
`aria-labelledby={labelId}`. Added `withSelectListboxLabel` and applied it to
`SettingSelect` (13 source callsites), AppKeybindings' four direct selectors,
DictationLanguage's repeated row selector and MultiDevice's three selectors.
Visible-label `labelId` paths remain unchanged. The static audit now treats
trigger naming and popup-listbox naming as separate contracts across all direct
MUI Select imports in desktop components.

The actual AppKeybindings dialog test opens all four default/per-app insertion
and paste selector variants (including a second target), checks each listbox's
distinct name, and Escape-closes without dismissing the parent dialog. The
repeatable LocalStyleProfiles and PillLoadingIndicator Select tests also open
their popup and assert the listbox name matches the combobox. DictationLanguage and MultiDevice component tests also assert
the opened listbox names. The expanded sixteen-file focused set, covering Select/dialog names, App
Keybindings variants, repeatable settings Selects, microphone contexts, ToneSelect,
ApiKeyList and provider Autocomplete popups, passed **198/198**. Desktop and WDIO
TypeScript, targeted Oxlint, Prettier and `git diff --check` passed.
No new preview/native rebuild was run; this is component/DOM contract evidence,
not screen-reader validation or a completed inventory. In a follow-up pass,
found a dangling generated listbox label in the generic ApiKey model picker. It
now references that same route's rendered section caption rather than MUI's
missing `${id}-label`; the actual picker test opens the suggestions with
ArrowDown and resolves the listbox label to the visible section caption in both
transcription and post-processing contexts. The Ollama and OpenAI-compatible
shared free-solo tests also resolve their popup names to the actual “Model”
label. ApiKeyList, Ollama and
OpenAI-compatible picker suites passed **61/61**; desktop and WDIO TypeScript
and formatting passed. Full runtime family matrix and
compact/theme/native/AT checks remain open. Source notes and links are in
`437-overlay-audit-queue.md`.

## MUI Tooltip hoverability and duplicate guidance

Primary-source review confirmed the WAI-ARIA APG tooltip pattern is still work
in progress/no consensus; MUI's Tooltip docs are the implementation guidance
here. Installed MUI 9.3.1 source applies a string `title` as the child's
accessible label by default, while `describeChild` uses an accessible
`aria-describedby` only while open. MUI explicitly warns that
`disableInteractive` fails WCAG 2.2 SC 1.4.13's hoverable condition.

Removed `disableInteractive` from seven tooltip paths and removed three
redundant style-icon tooltip sources whose explanations are already visible in
the option labels. A new StatusTooltip test moves the pointer from trigger onto
the popup and confirms it remains available. The dense ActivityHeatmap tooltip
was the exception because interactive poppers intercepted 10px neighboring
day targets. Replaced it with a persistent inline detail below the grid,
updated by pointer, touch and keyboard selection and dismissible with Escape;
revised tests cover handoff/persistence and ensure no tooltip popper is rendered.
This resolves the known overlapping-popper design conflict, but not all browser,
zoom, locale, theme, native WebView or AT verification. The refreshed parser now
reports **169 candidates / 84 files** (13 remaining Tooltip JSX sites). The
eleven-file tooltip/consumer plus SignIn email-dialog set passes **93/93** after
the inline detail change; the ActivityHeatmap suite separately passes **22/22**.
Desktop and WDIO TypeScript, targeted Oxlint (zero warnings/errors), Prettier
and `git diff --check` passed in the final verification after the tooltip change.
Details: `437-overlay-audit-queue.md`.

## Shared dialog-title runtime reconciliation

Traced seven `DialogTitleWithClose` JSX sites in seven source files, with the
shared backup shell serving Create and Restore (eight known runtime families).
Added a focused `SignInAccountStep` test for the previously untested email
sign-up dialog: it resolves the real title relationship, closes through both
the Close action and Escape, confirms parent-controlled dismissal, and checks
focus returns to the opener. It mocks the form and onboarding page shell, so
submit/error and compact visual states remain open. The full caller map and per-instance gaps are in
`437-overlay-audit-queue.md`.

## Direct MUI Dialog name and unsaved-navigation close audit

WAI-ARIA APG requires a dialog name from a visible title via `aria-labelledby`
or from `aria-label`. Source inspection of installed MUI 9.3.1 corrected an
earlier false positive: Dialog creates a title id, passes it via DialogContext,
and DialogTitle uses it by default. The presence of a visible child
`DialogTitle` is therefore a valid name strategy in this version; a literal
`aria-labelledby` search alone misclassifies it. Restored the existing
`dialog-accessible-name.test.ts` rather than replacing its stronger TSX checks
for nested/sibling titles, empty labels and dangling explicit references. No
needless explicit title IDs remain in affected components. Runtime assertions
were added to representative title consumers; per-instance state and rendered
AX checks remain incomplete.

`PromptLeave` did have no `onClose` handler, leaving Escape unable to complete
the expected keyboard dismissal. It now maps Escape/backdrop dismissal to
`blocker.reset` (the safe Stay result). A MemoryRouter regression opens the
real prompt, checks its MUI-generated title relationship and `aria-modal`, then
checks Escape leaves the route unchanged and restores focus to its link opener.

The MUI source contract suite passed **8/8**; a post-restoration targeted rerun
covering that suite, AppKeybindings, MultiDevice and PromptLeave passed **27/27**.
The final 12-file dialog/title set then passed **167/167**. A later pass added
DOM title-reference checks for API-key deletion, Tone create/edit and
Retranscribe. Those three component suites passed **91/91**. The final expanded
seven-file suite passed **123/123**, including the source contract and existing
settings-dialog title checks. Desktop and WebDriver TypeScript, targeted
Oxlint (zero warnings/errors), Prettier and `git diff --check` passed after the
test additions. Vitest printed React Router future-flag notices, an existing
ChangePassword child-key warning and a canvas `getContext()` warning. None
failed a test. These DOM assertions verify references and text, not the browser
accessibility tree or assistive-technology output. See
`437-overlay-audit-queue.md` for the remaining dialog states and sources.

## Tooltip source-site reconciliation (still not full runtime validation)

The current source scan's 13 `Tooltip` JSX candidates reconcile to 12 desktop
non-preview declaration sites plus the PreviewRoot-only tooltip. This is a
call-site source audit, not 13 runtime instances: wrappers expand into multiple
screens, conditions and data states. Rechecked installed MUI 9.3.1's exact
clone behavior against each pattern before recommending any change:

| Site | Trigger / current semantic contract | Finding / next evidence |
| --- | --- | --- |
| `common/OverflowTypography.tsx` | Overflow-dependent text; keyboard-focusable only when standalone; list rows delegate focus to parent. Tooltip title is the full ReactNode. | Component test covers clipped/unclipped, hover, focus, Escape, parent-row focus and no nested tab stop. Browser computed name/description and actual resize/font/zoom states remain unverified. |
| `common/StatusTooltip.tsx` | Focusable IconButton; button `aria-label` equals title; click toggles explanatory popup. | No name loss, but tooltip repeats the control's accessible name rather than describing it. Evaluate real caller status semantics before changing. |
| `common/ConditionalTooltip.tsx` → `settings/SettingSummaryRow.tsx` | Tooltip is on the focusable row, `describeChild` is enabled, and the row owns an explicit visible/accessible name. | Source and focused tests already cover name/description wiring; verify at least one actual runtime row and hover/focus persistence. |
| `common/Section.tsx` | Blocked subtree inside a pointer shield wrapper. | Current source search found no import/use of this component outside its own declaration; keep it as an orphan candidate, not runtime coverage. |
| `home/GettingStartedList.tsx` | Focusable info button has its own contextual `aria-label`; tooltip is a description. | Native WebKit confirms the actual style-guidance item, computed button role/name, tooltip role/content, live `aria-describedby` relation, pointer transfer/Escape, and a real WebDriver Tab into the trigger opens it with the description still associated. Other checklist item text/state and screen-reader output remain open. |
| `home/HomeAnalyticsGrid.tsx` | Focusable metric wrapper; tooltip describes the metric, not a replacement name. | The wrapper now exposes a named `group` (“Dictation speed”) so the focusable generic is not nameless; an odometer regression asserts its rendered role/name attributes. Native WebKit exercised the existing live tooltip text, `aria-describedby` relation, pointer transfer, and Escape using the pre-change bundled app, so the new group/name markup still needs current-binary browser verification. |
| `root/SenderReceiverChip.tsx` | Focusable chip with visible label; tooltip is an additional status description. | Semantically intentional; probe sender and receiver variants, not just one chip. |
| `settings/ProviderFormFields.tsx` | Help IconButton has a concise own name; long `/v1` explanation uses `describeChild`. | Good source contract; test the open tooltip's actual relation and persistence in a live provider form. |
| `settings/ApiKeyList.tsx` | Tooltip wraps a span around a named IconButton; the span preserves pointer hover when the button is disabled. | Tooltip's generated name/description is on the wrapper, not the control; enabled control already has matching name. Disabled help is pointer-only by design and requires product review, not an automatic `describeChild` edit. |
| `styling/StylingDialog.tsx` | Direct Edit IconButton; ReactNode title “Edit style”; button has matching explicit name. | While open MUI's `aria-labelledby` may take precedence over `aria-label`, but names resolve to the same text. Native dialog/tooltip overlap and Escape ordering need live interaction evidence. |
| `tones/ToneSelect.tsx` | Tooltip wraps span around Manage styles IconButton; button has its own labelledby covering the same action plus selected style. | Tooltip's `aria-label` lands on wrapper, not button; action name is independently present. Probe disabled, open-menu, focus and localized variants. |
| `transcriptions/TranscriptionOptionsMenu.tsx` | History helper wraps spans around named quick-action buttons and disabled controls; dynamic copy tooltip title changes after success. | Native WebKit now confirms the actual Copy text hover tooltip opens with computed role `tooltip`, remains hovered while the pointer enters it, closes on Escape, and leaves computed button role/name `button` / `Copy text`. Keyboard-open, disabled pointer, and other actions remain open. Success feedback is the snackbar. |
| `preview/PreviewRoot.tsx` | Preview-only toolbar controls. | Not packaged desktop runtime; keep separate from product acceptance. |

The visible-text/description distinction is now anchored to both source and the
installed MUI implementation: with `describeChild`, MUI adds `aria-describedby`
when open; without it, a string `title` is cloned as `aria-label`, and a
non-string title as `aria-labelledby` while open. The five current explicit
`describeChild` sites are ProviderFormFields, SenderReceiverChip,
HomeAnalyticsGrid, GettingStartedList and SettingSummaryRow. The wrapper and
same-name cases above need instance-aware decisions, not a global prop sweep.
No active production `disableInteractive` usages were found in this scan, so no
WCAG 2.2 SC 1.4.13 interactive-tooltip anti-pattern was identified at source
level. Pointer/focus dismissibility, hoverability and persistence have only
partial component coverage and are not being marked WCAG-conformant from source
inspection alone.

## Browser-computed accessible roles and names — follow-up

Rechecked primary guidance before widening accessible-name evidence: the APG
tooltip pattern remains draft/no-consensus, while WCAG 2.2 SC 1.4.13 makes
hover/focus content dismissible, hoverable and persistent. MUI's installed 9.3.1
implementation warns in its prop contract that `describeChild` makes a tooltip a
description rather than a label, and uses `aria-describedby` while open;
without it, a string title is applied as `aria-label` and a non-string title
uses `aria-labelledby` while open. Therefore a named trigger may have its
existing accessible name overridden at runtime. The earlier inconsistent
`describeChild` cases are higher-priority instance checks, but no blanket source
change has been made without auditing their content/name semantics.

Added native WebDriver `getComputedRole()` / `getComputedLabel()` assertions to
the History row context-menu and Audio dialog contracts. After following the
repository's G39 measured setup, I resolved the stale toolchain copy by pulling
the current static musl driver from payload commit
`8a23cfa37b519649594abafe678635586a1502aa`. The native WebKit/Tauri contract run
passed **9/9** with the new computed commands active. WebKit returned `menu` /
`Context menu` for the actual History context menu and `dialog` / `Audio` for
the actual Audio modal; exact request/result lines are preserved in
`/tmp/mausissue437-wdio-native-contracts-computed-final.log`. A follow-up added
live History Copy and Getting started tooltips, including pointer transfer and
Escape dismissal; native computed names/roles are preserved for each trigger and
the Getting started tooltip's `aria-describedby` relation resolves in the live
page. At that checkpoint the full native suite passed **11/11**. Its log is
`/tmp/mausissue437-wdio-native-contracts-tooltip-final.log`; the later Home
speed-tooltip expansion is recorded below. Native computed
role/name evidence is browser-level only; it does not establish screen-reader
announcements or assistive-technology behavior. The repeat run used the staged
sysroot and debug preview app, not a production/package build.

## Remaining gates and scope decisions

- Native exploratory evidence now covers corrected History empty-state setup and the separate History Options menu's trigger labeling, initial action focus, End-to-Delete navigation, Escape dismissal and focus return; a real History-row right-click context menu with its accessible name, End-to-Delete `aria-activedescendant`, viewport-bounded geometry, Escape and focus return; Audio slider keyboard commit/readout/`aria-valuetext` and Escape focus return; plus Add term Replacement switching, entry of both labeled fields, canceling and confirming the unsaved-draft dialog, and focus return. The latest WebKitGTK/Tauri debug WDIO run passed **12/12** contracts using preview frontend assets and the existing debug no-bundle Tauri executable. It now covers History Copy, Getting started, and Home dictation-speed tooltips in addition to the History menus, Audio slider, and Add term flows. The Home speed contract verifies current browser tooltip role/content, its live `aria-describedby` relation, pointer transfer, and Escape from an actually focused trigger. Caveat: the Tauri executable embeds the frontend built before the new Home speed `role=group` / accessible-name markup; native verification exercises the prior tooltip instance, while the new markup has a passing focused component regression. Rebuilding that executable was blocked by unavailable crates.io access (TLS failure) and an incomplete local offline crate index (`base64` missing); temporary Cargo/Tauri config edits were restored. This is not a production/package build; native persistence, real audio output, AT and screen-reader behavior remain unverified. See `437-native-webdriver-smoke.md`.
- The overlay candidate discovery (169 syntax candidates / 84 files in the refreshed parser scan) is still not per-instance triage. This checkpoint specifically re-read the dictionary create dialog: pending writes can still finish after dismissal, the in-memory draft is not restart durable, and the “Copy text” action appears only after uncertainty. The separate durable settlement proposal remains exploratory and unapproved. No native call can be assumed canceled by AbortSignal or dialog closure.
- Exact-head full-diff standards receipt is still a placeholder. A working-tree review cannot be honestly recorded as a receipt for a different commit/head. Fallow's assigned-base result remains warning-level and the slider addition enlarged an already warned function; resolve with a current exact-head review, not by editing the receipt optimistically.
- PR #454 remains open on hosted head `e69cb5a4f3947249a7d16fb7dfea2728e0f50f03`, while local `HEAD` is `4871b5c2` and the working tree has further changes. A fresh read-only `gh pr view` reports base `arena/0.1.6-consolidation`, review decision `APPROVED`, and `mergeStateStatus: UNKNOWN`; the rollup includes successful build/test/lint checks and both successful and failed “Full-diff coding standards review” runs. These hosted results are for the old pushed head, not the current uncommitted working tree; reconcile only after an authorized push/PR update. Keep the PR open. The explicit-authorization constraint prohibits merging without user authorization; no push or merge was performed.

## Verification still required

The latest completed native WebKit/Tauri debug no-bundle run passed the full native WebDriver spec: **12/12**, including computed role/name assertions for the History context menu and Audio dialog, plus History Copy, Getting started and Home speed tooltip interaction/description contracts. The Home speed native case ran against the earlier embedded frontend, not the new source markup (the rebuild is blocked on the missing Cargo registry dependency described above); its updated `role=group`/name is covered by the focused component test only. The separate direct MiniBrowser experiment remains blocked by missing PNG pixbuf support in the staged sysroot; that is not the Tauri-native path and does not block these contracts. The current vendor-branch static `tauri-driver` was used; the dynamically linked GLIBC 2.39 binary is confirmed to be an older partial payload copy. Do not treat computed browser names as screen-reader or assistive-technology evidence. Latest log: `/tmp/mausissue437-wdio-native-contracts-home-speed-final.log`; earlier exact returns are documented in `437-native-webdriver-smoke.md`.

The preview build emitted existing externalization/dynamic-import and large-chunk warnings. The focused shared context-menu, chat, dictionary, transcript and styling row suites previously passed **154/154**. After adding explicit menu-name assertions, the current seven-suite consumer rerun passed **81/81**; a separate seven-suite pass for row behaviors plus MenuPopover keyboard/handoff and ConversationListItem's accessible relationship passed **72/72**. Desktop TypeScript and WDIO TypeScript (`tsc --noEmit -p webdriver/tsconfig.json`) passed; targeted Oxlint passed with zero warnings/errors; Prettier and `git diff --check` passed. The localized `context_menu` label is present in all ten supported locale catalogs. The exploratory debug executable is not a production/package build. Native persistence, real audio, AT, screen-reader announcements, exact-head standards review, independent review, full per-instance overlay coverage and PR reconciliation remain open. The first broad `pnpm --filter desktop test` run exposed stale overlay-discovery reconciliation data (counts, source line references, and the historical queue-only ActivityHeatmap provenance); after regenerating the snapshot and clarifying the historical queue, the discovery contract passed **4/4**. A full rerun then passed **568 files, 7,263 tests**, with **2 files / 54 tests skipped** and no failures. The skipped eval/integration tests require their separate opt-in conditions and were not exercised by this run.
