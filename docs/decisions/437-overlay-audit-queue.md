# Overlay audit queue: source discovery snapshot

This is a **queue**, not a completed interaction audit. Its initial textual-candidate
table was captured at local head `91b71bd`; it may include imports, type mentions
and shared implementations rather than separate runtime surfaces. It omits
other extensions and conditional routes hidden behind abstractions. The separate
[expanded TypeScript candidate snapshot](437-overlay-expanded-discovery.md) was
regenerated from the current working tree including the resolved merge of base
`6f49a2c2d3b7d86cc46c60aa971308b32b9452ec`
and reports 169 syntactic candidates in 84 files across 754 non-test TS/TSX
files. The snapshot table was regenerated again on 2026-12-26 to match the
current source line numbers after later source edits; the candidate count did
not change. Reconcile both sources with the issue,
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
evidence to an individual complete result. 85 unique instances in 86 rows now have
per-instance Chromium frames in [the runtime instance audit](437-runtime-instance-audit.md),
each row in dark and light, and a status-only trigger that renders no overlay is
recorded there in the accessibility section. The same record reconciles all 85 candidate files
this scanner lists to the instance that renders each one. Rows without an audit
row still wait on native WebView, assistive technology and OS-scaling
verification.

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
| `apps/desktop/src/components/common/MenuPopover.tsx` | Popover, MenuPopoverBuilder (shared fix supplies a generated trigger id and default menu `aria-labelledby` when callers omit an explicit label, preserves explicit labels, and labels nested submenus from their parent item; keyboard, focus, naming and handoff coverage in `MenuPopover.keyboard.test.tsx` / `MenuPopover.handoff.test.tsx`, plus native History Options validation in [437-native-webdriver-smoke.md](437-native-webdriver-smoke.md); individual consumer content and remaining open/close/edge states are not all audited) |
| `apps/desktop/src/components/common/OverflowTypography.tsx` | Tooltip |
| `apps/desktop/src/components/common/Section.tsx` | Tooltip |
| `apps/desktop/src/components/common/StatusTooltip.tsx` | Tooltip, StatusTooltip |
| `apps/desktop/src/components/common/ToolParamsTooltip.tsx` | Popover, ToolParamsTooltip |
| `apps/desktop/src/components/common/ToolPermissionPrompt.tsx` | ToolParamsTooltip |
| `apps/desktop/src/components/common/useContextMenu.tsx` | ContextMenu |
| `apps/desktop/src/components/composer/ComposerPage.tsx` | ContextMenu |
| `apps/desktop/src/components/dashboard/FeatureReleaseDialog.tsx` | Dialog |
| `apps/desktop/src/components/dashboard/PermissionsDialog.tsx` | Dialog |
| `apps/desktop/src/components/dictionary/AddTermDialog.tsx` | Dialog, ConfirmDialog (partial compact-preview evidence: [437-add-term-compact-evidence.md](437-add-term-compact-evidence.md); added exploratory native WebKit replacement-mode, field entry, unsaved-discard cancel/confirm, and focus-return smoke in [437-native-webdriver-smoke.md](437-native-webdriver-smoke.md); row remains open) |
| `apps/desktop/src/components/dictionary/DictionaryRow.tsx` | ContextMenu (partial current-tree Chromium keyboard/pointer evidence: [437-dictionary-row-context-menu-evidence.md](437-dictionary-row-context-menu-evidence.md); other row states and native/AT behavior remain open) |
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
| `apps/desktop/src/components/root/Header.tsx` | Historical `MenuPopoverBuilder` candidate removed by `ee7bf518` (single-item profile menu replaced by direct button opening `ProfileDialog`); current header profile trigger is not a popup. The `ProfileDialog` instance remains separately queued. |
| `apps/desktop/src/components/root/Root.tsx` | ContextMenu |
| `apps/desktop/src/components/root/SenderReceiverChip.tsx` | Tooltip |
| `apps/desktop/src/components/root/ThemeModeToggle.tsx` | Menu (partial Chromium fixture records 360×380 CSS-zoom-2 and 800×600 light/dark flows, ten locales, keyboard navigation/selection/Escape/focus return, a pointer-wheel selection, and before/after stills plus GIF: see the Theme-menu compact follow-up in `437-merge-blockers-and-next-cycle.md`. Source tests cover handler mapping and focus. These are fixture/CSS-zoom results, not packaged WebView, OS scaling, screen-reader, native title-bar, or preference-persistence verification; keep the runtime instance open.) |
| `apps/desktop/src/components/root/UpdateDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/AIAgentModeDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/AIPostProcessingDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/AITranscriptionDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/ApiKeyList.tsx` | Tooltip, Dialog |
| `apps/desktop/src/components/settings/AppKeybindingsDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/AudioDialog.tsx` | Dialog (partial Chromium preview checks for the actual dialog in light/dark and 360×380/800×600 cover keyboard decimal-step commits, distinct setting callbacks, and matching readout/`aria-valuetext`; a separate exploratory native WebKit smoke now covers both slider key commits, readout/`aria-valuetext`, Escape dismissal and focus return. Evidence and limits: [437-audio-short-window-evidence.md](437-audio-short-window-evidence.md) and [437-native-webdriver-smoke.md](437-native-webdriver-smoke.md). Slider behavior is not fully audited; production-package native persistence, real audio output and AT remain open.) |
| `apps/desktop/src/components/settings/ChangePasswordDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/ClearLocalDataDialog.tsx` | Dialog, ContextMenu |
| `apps/desktop/src/components/settings/DeleteAccountDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/DiagnosticsDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/DictationLanguageDialog.tsx` | Dialog |
| `apps/desktop/src/components/settings/MicrophoneDialog.tsx` | Dialog (partial current-tree Chromium compact preview evidence: [437-microphone-dialog-compact-evidence.md](437-microphone-dialog-compact-evidence.md); real device and native dialog behaviors remain open) |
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
| `apps/desktop/src/components/styling/ManualAddStyle.tsx` | MenuPopoverBuilder |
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
| `apps/desktop/src/components/transcriptions/TranscriptionOptionsMenu.tsx` | Tooltip, ContextMenu, MenuPopoverBuilder (partial History Options-menu evidence: [437-history-menu-compact-evidence.md](437-history-menu-compact-evidence.md); native WebKit smoke covers the trigger-labeled menu, initial action focus, End-to-Delete navigation, Escape dismissal and focus return in [437-native-webdriver-smoke.md](437-native-webdriver-smoke.md); row remains open) |
| `apps/desktop/src/components/transcriptions/TranscriptionsPage.tsx` | Dialog (partial compact Import audio evidence: [437-import-audio-compact-evidence.md](437-import-audio-compact-evidence.md); row remains open) |
| `apps/desktop/src/preview/PreviewRoot.tsx` | Tooltip, ContextMenu |

`PromptLeave.tsx` left this queue at base `3efc5d6b`, which deleted it as a module no import reached, so it is no longer a candidate.


## Reconciliation between the two discovery snapshots

The historical textual queue above has 74 file rows. The refreshed TypeScript
parser has candidates in 85 files. A path-set comparison is useful only as a
source-discovery reconciliation; it is not a runtime audit because the two scans
recognize different syntactic patterns and both include false positives. Keep
all of these rows open until the current source is tied to an actual instance,
route and trigger, or a precise removal/inapplicability explanation is recorded.

Expanded-scan paths not represented in the historical queue (23):

- `apps/desktop/src/components/dashboard/DashboardPage.tsx`
- `apps/desktop/src/components/dictionary/DictionaryPage.tsx`
- `apps/desktop/src/components/microphone/MicrophoneSelector.tsx`
- `apps/desktop/src/components/onboarding/TipToaster.tsx`
- `apps/desktop/src/components/root/AppWithLoading.tsx`
- `apps/desktop/src/components/root/RootDialogs.tsx`
- `apps/desktop/src/components/root/TitleBar.tsx`
- `apps/desktop/src/components/settings/AITranscriptionConfiguration.tsx`
- `apps/desktop/src/components/settings/BackupDialogShell.tsx`
- `apps/desktop/src/components/settings/FreeSoloModelAutocomplete.tsx`
- `apps/desktop/src/components/settings/LocalStyleProfilesSettings.tsx`
- `apps/desktop/src/components/settings/OllamaModelPicker.tsx`
- `apps/desktop/src/components/settings/OpenAICompatibleModelPicker.tsx`
- `apps/desktop/src/components/settings/OpenRouterProviderRouting.tsx`
- `apps/desktop/src/components/settings/PillLoadingIndicatorSetting.tsx`
- `apps/desktop/src/components/settings/PillLocateModifierSetting.tsx`
- `apps/desktop/src/components/settings/SettingRowControls.tsx`
- `apps/desktop/src/components/settings/VoiceActivationSettingsSection.tsx`
- `apps/desktop/src/components/settings/pages/AppearanceSettingsPage.tsx`
- `apps/desktop/src/components/settings/pages/DictationSettingsPage.tsx`
- `apps/desktop/src/components/styling/AppStylingLayout.tsx`
- `apps/desktop/src/components/styling/StylingPage.tsx`
- `apps/desktop/src/components/tones/ToneEditorDialog.tsx`

Historical-queue paths not found in the expanded scan (11):

- `apps/desktop/src/components/chats/ChatMessageBubble.tsx`
- `apps/desktop/src/components/chats/ChatMessageContent.tsx`
- `apps/desktop/src/components/common/BusyButtonLabel.tsx`
- `apps/desktop/src/components/common/ContextMenu.tsx`
- `apps/desktop/src/components/common/ContextMenuSurface.tsx`
- `apps/desktop/src/components/composer/ComposerPage.tsx`
- `apps/desktop/src/components/dictionary/DictionaryRow.tsx`
- `apps/desktop/src/components/onboarding/SignInNameStep.tsx`
- `apps/desktop/src/components/root/Root.tsx`
- `apps/desktop/src/components/settings/ClearLocalDataDialog.tsx`
- `apps/desktop/src/components/tones/ToneBasicsFields.tsx`

`ActivityHeatmap.tsx` is back in the expanded scan. The base theme work added
`HeatmapTooltip` and a MUI `Tooltip` around the grid, so the historical row is a
current candidate again and stays in both lists' reconciliation.

These lists need inspection: absence from one scan is not evidence that a
runtime surface was removed, and presence in the other is not evidence that the
candidate is a popup. The Header profile-menu candidate is specifically
reconciled in its row above; it was removed when the single-item menu became a
direct profile-dialog trigger. Do not silently mark any of the other unmatched
paths passed or deleted.

The issue starter also names `PersonalApiKeyDialog`; no source symbol with that
name exists in the current tree. `ApiKeyList` has an embedded API-key delete-confirm `Dialog`; its create/edit
forms are inline cards, not dialogs. Onboarding's `PersonalCredentialsForm` is a
page that accepts Deepgram/Groq credentials and separately opens a skip
`ConfirmDialog`. These are candidate-related workflows, not an assumed one-to-one
replacement for the missing issue name. Confirm their product/route relationship during the live
inventory; do not count the onboarding form page as a dialog.

### Source candidates absent from the naming matrix: first runtime-owner pass

The component-level visual matrix does not have a standalone row for these 22
expanded-scan paths. This first pass reconciles what each path represents in the
render tree so a wrapper, implementation, and caller are not counted as three
independent popups. It does **not** complete the instance/state audit: each
resulting surface still needs its own trigger, route, conditions, and interaction
states checked. A reference to a detailed queue section records evidence, not
closure.

| Candidate source | Source-to-runtime relationship | Still open / disposition |
| --- | --- | --- |
| `common/useContextMenu.tsx` | Shared hook creates a body-portal `ContextMenu` only after a caller's context-menu event; one possible surface per mounted caller/row, not one global menu. | Reconcile each caller instance (chat message, conversation, composer, dictionary, history, style rows, and onboarding); do not multiply the hook definition into a runtime count. |
| `dashboard/DashboardPage.tsx` | Authenticated shell mounts Feature Release, Permissions, Transcription Details, and `TipToaster`; `DashboardMenu` is a persistent navigation rail, not a popup despite the name. | Dialogs and tip stack remain separate instance families; inspect each trigger/condition rather than counting the shell once. |
| `dictionary/DictionaryPage.tsx` | Owns one AddTermDialog, conditionally opened from the page action or empty-state action; both triggers reach the same dialog instance. | AddTerm's replacement/glossary states are separately queued above; verify route trigger variants and focus return. |
| `onboarding/PersonalCredentialsForm.tsx` | Credential page owns a skip-confirmation `ConfirmDialog`; the form itself is not a dialog. | Confirm onboarding reachability, skip/cancel/error states and focus return; distinguish from the absent `PersonalApiKeyDialog` issue name. |
| `onboarding/TipToaster.tsx` | Dashboard-mounted portal stack can display multiple route-specific `TipCard`s plus one conditional `VoiceTypingTipCard`; cards are anchored fixed overlays, not MUI Tooltip instances. | Treat each card type, route/content variant, stack/scroll mode, and bottom-left re-dock as distinct checks. Existing compact/zoom evidence is partial; no whole-stack sign-off. |
| `root/AppWithLoading.tsx` | Root shell mounts Elevation Declined and (main window only) Clear Local Data; UpdateDialog is mounted only after elevation startup is ready. | Separate dialog workflows and gate transitions; the root wrapper is not another overlay. Verify composer/main-window and startup conditions individually. |
| `root/RootDialogs.tsx` | Global host mounts 18 independently state-driven dialog components, one potential active instance per controller; it is not a single dialog. | Enumerate each component under its own source row and test simultaneous/nested ownership boundaries; no host-level interaction can stand in for the 18 workflows. |
| `settings/BackupDialogShell.tsx` | Shared shell renders two distinct runtime dialogs: Create Backup and Restore Backup. | Create/restore progression and failure states remain separate; see the `DialogTitleWithClose` runtime table and each flow's evidence. |
| `settings/LocalStyleProfilesSettings.tsx` | Nine SettingSelect popups across the editor's profile/base/strictness and format-dependent writing controls, plus the delete confirmation. | Nine select popup names/options now have JSDOM interaction coverage, including prose and list-based format variants; visual geometry/theme/localization and delete-confirm runtime states remain open. |
| `settings/PillLoadingIndicatorSetting.tsx` | One SettingSelect popup on the Dictation settings route; option rows include animated/still previews. | Existing tests cover five named options, reduced-motion assets and selection; compact visual geometry and packaged/native behavior remain open. |
| `settings/PillLocateModifierSetting.tsx` | One conditional SettingSelect popup for the pill locate modifier on Appearance settings. | Existing tests cover listener-available/unavailable conditions, four named options, selection and now popup naming; visual/theme/native route checks remain open. |
| `settings/UpdateChannelSetting.tsx` | One update-channel confirmation workflow invoked when a channel change requires confirmation; it is not a persistent menu instance. | Inspect current/alternate channel, cancel/confirm, update availability, error and focus restoration separately. |
| `settings/VoiceActivationSettingsSection.tsx` | Dictation settings route owns one Configure dialog, a conditional sensitivity select when enabled, and a separate delete-recordings confirmation when saved recordings exist. `VoiceActivationDialog` is an internal dialog renderer, not a second dialog. | Sensitivity popup name/options/High callback now have JSDOM coverage; dialog enabled/error/sample/retention variants and destructive confirm remain open. |
| `settings/pages/AppearanceSettingsPage.tsx` | Scanner's `PartyPopper` candidate is a Lucide icon used as a SettingRow glyph, not an overlay. | Explicit false positive; no popup to audit at this source site. Other Appearance overlays/selects have separate source owners. |
| `settings/pages/DictationSettingsPage.tsx` | Owns the Dictation Language SettingSelect; Audio and Microphone dialogs are state requests rendered by the app's global dialog host, not nested in this page. | Language popup name/options/French callback now have JSDOM coverage. Audio/Microphone dialogs stay separate instance families; remaining route and visual states are open. |
| `settings/pages/PrivacyDataSettingsPage.tsx` | One page-owned ConfirmDialog for its privacy/data action. | Inspect the selected operation's exact destructive copy, cancel/confirm, pending/error and focus return. |
| `settings/pages/SystemSettingsPage.tsx` | One page-owned ConfirmDialog for a system-setting change. | Inspect the setting-specific warning, cancel/confirm, pending/error and focus return. |
| `styling/AppStylingLayout.tsx` | One default/global ToneSelect listbox in the styling layout; per-app ToneSelect is a separate caller in AppStylingRow. | Keep global and per-app selection/read-only contexts distinct; see ToneSelect and AppStylingRow rows. |
| `styling/StylingPage.tsx` | Styling route mounts one StylingDialog controller; the component itself supplies the dialog. | Reconcile open/edit/close and managed/read-only variants against StylingDialog's own row. |
| `tones/ToneCreateDiscard.tsx` | One ConfirmDialog guarding discard from the create wizard; it is nested within, but distinct from, the create dialog. | Inspect dirty/clean, cancel/discard and focus handoff; do not count it as another create wizard. |
| `tones/ToneEditConfirmations.tsx` | Two independently triggered ConfirmDialog surfaces in the tone edit flow. | Keep each confirmation as a separate instance and inspect its own destructive copy/actions, pending/error and focus return. |
| `transcriptions/TranscriptRow.tsx` | One TranscriptionOptionsMenu trigger per rendered History row; action tooltips are separate overlays. | Exercise no-audio, pending, repeated rows and each action; see the TranscriptionOptionsMenu evidence, which does not close every row variant. |

### Microphone selector runtime instances

The expanded scan's `MicrophoneSelector.tsx` candidate has at least two current
call sites. Keep these as separate instance rows rather than treating one shared
component test as both contexts.

| Runtime instance | Current evidence | Still open |
| --- | --- | --- |
| Settings `MicrophoneDialog` → `PreferredMicrophoneSection` | A jsdom integration test mounts the real selector, checks its visible label/`aria-labelledby`, loaded-device and selection callbacks, disabled state, and MUI Select Escape/focus restoration. The actual `/dashboard/settings/dictation` preview route was then driven into the real `MicrophoneDialog` at 180 × 190 CSS px (DPR 2): the paper is 156 × 166 and scrolls as one surface (1,832px scroll content); focusing the field scrolls it into view. The open menu's actual 146px list has no page-level horizontal overflow. The `Automatic`/`Recommended` pairing and `Preview microphone`/`Default` option were visibly clipped in a controlled before capture, so compact-width menu items now stack labels/badges, allow long names to wrap, and bound the menu to the viewport. The [before](../assets/437-microphone-compact/microphone-selector-open-before-180x190.png) and [after](../assets/437-microphone-compact/microphone-selector-open-after-180x190.png) captures are the same synthetic route/state; after, Chromium's AX tree names the listbox `Microphone` and preserves complete option names (`Automatic Recommended`, `Preview microphone Default`). ArrowUp + Enter selects Automatic, dismisses only the menu, and leaves the parent dialog mounted; there are no browser errors. This is browser-preview fixture evidence, not actual hardware or persistence. | One synthetic device only; no duplicate/prefix-sharing names, target WebView, native AT, or real device-change. At this viewport the menu nearly fills the screen and the whole dialog scrolls; recheck very long localized/device labels and action reachability in packaged runtime. |
| Onboarding `MicCheckForm` when `showMicSelector` is true | `MicCheckForm.selector.test.tsx` mounts the actual `MicCheckForm` and real `MicrophoneSelector` (only native device enumeration and onboarding actions are mocked). With global capture already active to avoid starting a recording, it opens the “Try another mic” disclosure, verifies `aria-expanded`/`aria-controls`, the inline labelled combobox, loaded synthetic devices and refresh control, then uses ArrowDown twice + Enter to choose the second device. The saved-choice action receives that exact device; the MUI listbox closes and focus returns to the combobox. “Use this mic” closes the disclosure and explicitly returns focus to the persistent “Try another mic” prompt. Separately, a Chromium browser-preview run used the production `/onboarding` route, onboarding scenario data and the actual `MicCheckForm` at **320 × 640** and **180 × 190 CSS px**, DPR 1, with preview-only controls hidden. At 320 × 640 the stacked panes fit the width, the whole page has no horizontal overflow, and the scrollable onboarding surface exposes the selector and actions. The open MUI menu is 278 × 129 at x=21, y=494; both options fit the viewport. At 180 × 190 the selector field is brought into view by scrolling; the open menu is 146 × 183 at x=17, y=1, with both wrapped options inside the viewport and no horizontal document overflow. ArrowDown + Enter selects the preview microphone and closes the menu; “Use this mic” and then “Looks good” were each reached and activated after the surface scrolled, with the action button inside the viewport. Captures: [320 × 640 open menu](../assets/437-microphone-compact/onboarding-picker-menu-320x640-verified.png), [320 × 640 selector action](../assets/437-microphone-compact/onboarding-picker-action-320x640-verified.png), [180 × 190 open menu](../assets/437-microphone-compact/onboarding-picker-menu-180x190-verified.png), [180 × 190 selector action](../assets/437-microphone-compact/onboarding-picker-action-180x190-verified.png), and [180 × 190 normal action](../assets/437-microphone-compact/onboarding-miccheck-action-180x190-verified.png). The trigger uses the existing static “Back”/“Try another mic” messages, verified in all ten locale catalogs. Disclosure semantics follow the [WAI-ARIA APG Disclosure pattern](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/); the inner selection follows MUI’s [Select accessible-label guidance](https://mui.com/material-ui/react-select/#accessibility). This is browser DOM/layout and synthetic keyboard evidence with preview microphone data; starting recording was cancelled by the selector interaction and no real audio was captured. It does not establish genuine browser zoom, packaged WebView, native Tab/AT, or actual-device behavior. | Verify native microphone enumeration failure/retry and a subsequent real recording after device changes; target WebView, native AT, and hardware behavior remain unverified. The 180 × 190 layout requires substantial scrolling, so this confirms reachability rather than comfortable reading. |

Before this follow-up, the option names used MUI `Typography noWrap`; the
existing long-name jsdom assertion checked only that the full string remained in
`textContent`. The compact fix wraps labels and stacks recommendation/default
chips below them at widths ≤240px, while preserving complete AX option names.
A viewport-width boundary probe found the recommendation chip clipped at 221px
with the original horizontal layout; at 221px after the change, title and chip
fit inside the 172.5px menu paper. At 241px, the normal horizontal row fits
inside a 209px paper. ArrowUp + Enter at the narrow edge selects Automatic,
closes the menu after its transition, and leaves the parent dialog open. The
before/after Chromium captures still resolve only the 180px clipping
reproduction for a one-device fixture, not similar-name distinguishability or
both runtime contexts. Inspect duplicate/prefix-sharing names, localized long
labels, refresh failure, and real device-change where available; otherwise
record the concrete unavailable device boundary.

### Free-solo model-picker overlay instances

`OllamaModelPicker` and `OpenAICompatibleModelPicker` both render the shared
`FreeSoloModelAutocomplete`. In `ApiKeyList`, these provider branches occur only
for `context="post-processing"`, including the API-mode branches in both
`AIPostProcessingConfiguration` and `AIAgentModeConfiguration`.

| Runtime instance | Current evidence | Still open |
| --- | --- | --- |
| Post-processing settings in `AIPostProcessingDialog` | The shared `FreeSoloModelAutocomplete` now opts into MUI `autoHighlight`: opening its list by ArrowDown exposes the first available option as the active descendant rather than requiring a second arrow. This follows the [WAI-ARIA APG combobox keyboard guidance](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/) and MUI's [`autoHighlight` prop](https://mui.com/material-ui/api/autocomplete/#props). `OllamaModelPicker.test.tsx` exercises its actual MUI autocomplete with fetched synthetic models: accessible label association, one-ArrowDown opening/highlighting, Enter selection callback, Escape collapse/focus, and stalled-list error/retry plus stale-result rejection. `OpenAICompatibleModelPicker.test.ts` separately covers free-text entry, a keyboard-highlighted option and Enter selection through the same autocomplete, plus preservation of a custom typed value on Enter while a suggestion is auto-highlighted and across input blur. | The dated Chromium route probe below adds the real dialog shells but still uses intercepted synthetic repository results. Verify live providers, endpoint errors, duplicate or prefix-sharing identifiers, persistence and target WebViews. OpenRouter and native assistive-technology behavior remain separate/unverified. |
| API mode in `AIAgentModeDialog` | Source traces the same provider branch through `AIAgentModeConfiguration` and `ApiKeyList`; `ApiKeyList.test.tsx` mounts the actual API-mode agent configuration and picker. It does not mount the containing dialog. | The dated Chromium route probe below verifies the OpenRouter branch in the actual dialog shell. Still verify save/disable/error states, provider-specific failure paths, native persistence and target WebViews. |
| OpenRouter model picker in either provider dialog | `OpenRouterModelPicker.test.tsx` mounts the actual component with mocked store/actions and a bounded virtual-window fixture. Its eight tests cover collapsed/expanded activation and the stable disclosure region relationship, loading skeleton, retryable error, selected state, native model-button selection, row-specific add/remove favorite names with model identity, disabled transitions for model selection/favorites/retry, the translated search accessible name and semantic `h3` category headings (catalog entries in all ten locales), an announced no-results state, Escape from search or a model row, focus return to the persistent trigger after dismissal/selection, Escape containment in a real MUI `Dialog` shell, and forward/backward Tab focus handoff across model rows recycled outside the current virtual window. The installed `react-virtuoso` 4.18.11 exposes `VirtuosoHandle.scrollIntoView` with a `done` callback, and its [official keyboard-navigation example](https://virtuoso.dev/react-virtuoso/virtuoso/keyboard-navigation/) uses that callback to update active-item state after scrolling; this is application-managed focus, not automatic Virtuoso focus management. The picker intercepts Tab at the last mounted model/favorite control and Shift+Tab at the first mounted control, uses `scrollIntoView` with `behavior: "auto"`, and focuses the next model button or previous row's favorite action from `done`. A request token cancels stale delayed handoffs after search changes or collapse; the delayed-completion test simulates a deferred callback after collapse and confirms focus stays on the restored trigger. The bounded test mock invokes the callback after advancing its virtual window (or deliberately defers it), so it verifies callback wiring and cancellation intent only—not real Virtuoso scroll timing or recycling. Model rows remain native `type="button"` elements rather than hand-rolled button roles. `ApiKeyList.test.tsx` integration tests mount the actual picker through both configurations, confirm it appears in post-processing context but not transcription context, and mount it inside both complete `AIPostProcessingDialog` and `AIAgentModeDialog` shells with synthetic OpenRouter data. The route-shell checks confirm picker Escape dismisses only the picker, leaves its containing dialog mounted, and restores focus to the persistent collapsed trigger. Provider/store operations remain mocked; these tests do not prove native persistence, screenshot geometry, or browser focus-trap behavior. The surface expands inline rather than as a popper. | The dated Chromium evidence below verifies both shells at a narrow CSS viewport, but not genuine browser zoom. The window fixture verifies focus handoff logic, not the full remote catalogue, recycling under rapid movement, or provider persistence; packaged WebView and assistive-technology behavior remain open. Confirm the individual-button model/favorite interaction remains efficient with the full catalogue and redesign the documented mutually exclusive selection semantics. |

The Ollama and OpenAI-compatible model pickers are MUI `Autocomplete`
listbox poppers, not `Select` menus. Both provider tests now assert the popup's
`aria-labelledby` resolves to the rendered “Model” label; the generic picker
asserts the same for both transcription and post-processing contexts. Their
component tests simulate keyboard events but do not establish actual keyboard
hardware, native WebView, or screen-reader conformance.

#### Dated runtime extension — 2026-12-23

A real headless Chromium run used the actual `AIPostProcessingDialog` and
`AIAgentModeDialog`, with fixture-only provider/model data. This is browser DOM
and layout evidence, not packaged WebView or assistive-technology evidence.
The baseline includes a 320 × 640 CSS viewport because [WCAG 2.2 SC 1.4.10
Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html) sets 320 CSS
px as the vertical-content test width (equivalent to 1280 CSS px at 400% zoom);
[SC 1.4.4 Resize Text](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html)
separately requires text to reach 200% without loss. These narrow viewport runs
are not a substitute for testing actual browser zoom.

At 320 × 640 CSS px, all six combinations of the two actual dialog shells and
OpenRouter, Ollama, and OpenAI-compatible provider branches fit in 256 × 576
CSS px papers. The OpenRouter search input was 97px wide; the other providers'
actual autocomplete popup was 170 × 256px and fully inside the viewport. No
page-level horizontal overflow or browser errors were observed. At 320 CSS px,
the picker surfaces and open listbox were visible; keyboard selection was
separately exercised at 360 × 760. These are not live endpoint data or
persistent-write checks.

The OpenRouter picker expanded in both shells. At a 360 × 760 CSS viewport
(DPR 1), each dialog was 296 × 696 CSS px. At 180 × 380 CSS px (DPR 2, a
responsive-viewport/DPR emulation only), both papers fit at x=12, y=12,
156 × 356 CSS px with no page-level horizontal overflow. The post-processing
content had a 221px scrollport and 1,097px of content; the actual search input
remained 53px wide after compact card/dialog padding and the responsive search
header changes. A more severe 180 × 190 viewport now uses an edge-to-edge
compact dialog shell instead of preserving wide-window margins. The post-processing
content scrollport increased from 32px to 96px; the agent-mode scrollport is 83px.
The title and Done action remain visible, and long content remains scrollable, but
both are still severely height-constrained layouts with substantial internal
scrolling; this is an improvement, not a claim of comfortable default reading.
The before/after captures use the same Chromium harness and 180 × 190 CSS viewport
(DPR 2): [post-processing before](../assets/437-provider-short-height/post-processing-before-180x190.png),
[post-processing after](../assets/437-provider-short-height/post-processing-after-180x190.png),
[agent-mode before](../assets/437-provider-short-height/agent-mode-before-180x190.png),
and [agent-mode after](../assets/437-provider-short-height/agent-mode-after-180x190.png).
The prior style was temporarily restored in the same source tree for the “before”
captures; these are direct browser screenshots of that prior CSS, not an image
mock-up.

The new max-height treatment also preserves a bounded, internally scrolling
content area at 320 × 200 (118px in each dialog), while retaining the centered
shell at 180 × 380 and 320 × 640. At 180 × 190, opening the actual OpenRouter
picker autofocuses its search field within the visible viewport in both dialogs;
selecting the first mounted synthetic model or pressing Escape collapses the
picker, restores focus to its same trigger and keeps the parent dialog open. On
initial open at both 320 × 640 and 180 × 190, Chromium focuses the named dialog
paper (`role=dialog`, `tabindex=-1`), rather than a deep setting control; this is
a browser focus observation, not assistive-technology evidence. The nested
power-mode confirmation now keeps Cancel and the
long confirm action visible while its warning copy scrolls in a 61px content
region; the actions remain in an 81px footer, scrolling the warning copy does
not move them, and Escape cancels only the warning while leaving the parent
agent dialog open. The settled-state warning captures in [light](../assets/437-provider-short-height/power-mode-warning-after-180x190.png)
and [dark](../assets/437-provider-short-height/power-mode-warning-dark-after-180x190.png)
replace an earlier frame taken during the nested dialog's entrance transition,
which showed parent content bleeding through before the warning paper became
opaque. [Keyboard-focus captures in light](../assets/437-provider-short-height/power-mode-warning-keyboard-focus-180x190.png)
and [dark](../assets/437-provider-short-height/power-mode-warning-dark-keyboard-focus-180x190.png)
show the heading focus ring; a [French dark-mode capture](../assets/437-provider-short-height/power-mode-warning-fr-dark-180x190.png)
records the long translated title/action; a dark [scrolled-to-end capture](../assets/437-provider-short-height/power-mode-warning-dark-end-after-180x190.png)
shows the end of the warning copy. Geometry/focus was repeated in all ten
locales and both schemes at 180 × 190 (20 combinations): the parent stays
`aria-hidden`, title focus remains inside the viewport, content scroll regions
range from 61–80px high for 198–704px of translated copy, and both actions stay
fully visible in an 80–81px footer. Escape removes only the warning and returns
focus to the localized power-mode toggle. No page-level horizontal overflow or
browser errors appeared. Because the warning is three structured paragraphs, it now
omits `aria-describedby` rather than making a screen reader announce the entire
warning as one unstructured description. Following the [APG modal-dialog guidance](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/), keyboard activation places initial focus on the warning heading (`tabindex=-1`) after the transition; the labelled warning region remains a separate Tab stop for reading/scrolling. Chromium at both 180 × 190 and 320 × 640 confirms heading → region → Cancel → confirmation → region traversal, the named dialog and separately named region with no dialog description in its AX tree, and Escape returning focus to the power-mode toggle. The focused heading has a visible scheme-aware ring. This is browser AX/focus evidence, not native screen-reader evidence. These are fixture-backed Chromium checks, not genuine browser zoom, OS scaling, packaged WebView, or native assistive-technology verification.

OpenRouter traversal was repeated in both actual shells using Chromium and the
80-model fixture: the last mounted favorite at model row 5, Tab, focus on row 6
after Virtuoso scroll/recycling, then Shift+Tab back to row 5's favorite. There
were no browser page or console errors. This confirms runtime handoff in these
two shells with a synthetic catalogue, not the full remote catalogue or a
packaged runtime. Chromium's `Accessibility.getFullAXTree` identifies each
favorite action with the action plus its model name and ID (instead of exposing
80 repeated “Add to favorites” names); a focused assertion covers that label.
The model-selection control still appears in the browser AX tree as a button
with `aria-pressed`, which confirms the known selected-vs-toggle mismatch, not
that a screen reader handles it correctly. The dialog itself is named from its
title. This is Chromium's computed accessibility tree, not assistive-technology
verification. In both dialog shells, Escape from the expanded picker leaves the
parent dialog mounted and restores focus to its collapsed trigger.

The 320 × 640 layout probe was repeated for all six dialog/provider routes in
dark scheme: each paper remained 256 × 576 CSS px, the autocomplete listboxes
remained inside the viewport, and no page-level horizontal overflow or browser
errors appeared. This is geometry and color-scheme evidence, not a contrast
measurement.

Final local verification on this tree: `pnpm --filter desktop test` passed
**560 files / 7,209 tests**, with 2 test files and 54 tests skipped. The earlier
full run exposed that a temporary audit harness under `src/` changed the
discovery source count and its unused fixture hostname tripped the CSP contract;
the harness was moved to the desktop app root and that hostname removed, with
both contracts preserved. This short-height follow-up then moved the agent-mode
dialog's opening line and exposed a stale source-discovery line snapshot; the
snapshot was updated to the newly discovered site, and the full suite reran
successfully. Targeted discovery and CSP contract tests also passed 10/10.
After the locale-harness and short translated-placeholder follow-up,
`pnpm --filter desktop test` again passed **560 files / 7,209 tests** (2 files /
54 tests skipped); the focused OpenRouter/dialog/translation set passed 103/103.
Desktop lint, typecheck, formatting, `git diff --check`, and
`pnpm --filter desktop build:preview` also passed on that tree. Vite still
reports the repository's existing large preview chunk warning; the build exits
successfully. The full suite is source/test evidence and does not change the open
packaged WebView/assistive-technology boundary.

| Runtime instance | Direct Chromium observations | Remaining boundary |
| --- | --- | --- |
| `AIPostProcessingDialog` → OpenRouter model picker | At 320 × 640 in light and dark: 256 × 576 dialog, 97px search field, no document overflow. At 180 × 380 CSS px (DPR 2): 156 × 356 paper, 53px search field, 221px content scrollport, no document overflow. Escape collapses and restores focus to the same trigger; Tab/Shift+Tab crosses the recycled row boundary 5→6→5. | Synthetic 80-model catalogue; no full remote catalogue, genuine zoom, native persistence, packaged WebView, or AT. |
| `AIAgentModeDialog` → OpenRouter model picker | Same 320 × 640 light/dark shell size and search field width. At 180 × 380 CSS px (DPR 2): 156 × 356 paper, 53px field, 155px content scrollport; Escape and recycled Tab traversal pass with the persistent trigger. | Synthetic catalogue; no genuine zoom, packaged WebView, or AT. Agent content remains a long scroll surface. |
| `AIPostProcessingDialog` → Ollama model picker | At 320 × 640 light/dark: field 127px and suggestion panel 170 × 256, fully within the 256 × 576 shell. At 180 × 380 CSS px (DPR 2): field 83px and popup 126 × 142, fully in viewport. At 180 × 190 and 320 × 200, keyboard-highlighted options fit in the bounded popup and Enter selects. | `OllamaRepo` is intercepted to return fixtures; no endpoint, retry/failure, or persistence behavior. |
| `AIAgentModeDialog` → Ollama model picker | Same light/dark 320 × 640 and 180 × 380 field/popup bounds; at 180 × 190/320 × 200, ArrowDown/Enter selects and leaves the parent dialog open. | Synthetic repository response; no endpoint, retry/failure, native persistence, packaged WebView, or AT. |
| `AIPostProcessingDialog` → OpenAI-compatible model picker | At 320 × 640 light/dark: field 127px and 170 × 256 listbox remain in the dialog. At 180 × 380 CSS px (DPR 2): field 83px and 126 × 142 popup remain in viewport. At 180 × 190 and 320 × 200, keyboard-highlighted options fit in the bounded popup and Enter selects. | `OpenAICompatibleRepo` is intercepted; secure-fetch allowlisting, endpoint failures, persistence, packaged WebView, and AT are unverified. |
| `AIAgentModeDialog` → OpenAI-compatible model picker | Same light/dark 320 × 640 and 180 × 380 field/popup geometry; at 180 × 190/320 × 200, ArrowDown/Enter selects and leaves the parent dialog open. | Synthetic repository response; secure-fetch behavior, persistence, packaged WebView, and AT remain open. |

The same harness has isolated `provider=ollama` and
`provider=openai-compatible` routes for both dialogs. Its repository prototypes
return three synthetic long model identifiers; no provider/network request is
made. Model selection updates the in-memory audit fixture through a mocked
repository method and is not persisted. At 180 × 190 and 320 × 200 CSS px, an
initial ArrowDown highlights the first option, another moves to the second, and
Enter selects it, closes the listbox, and leaves the parent dialog open across
both provider branches and both dialog shells. The responsive popup is 64px
high at 180 × 190 and 68px high at 320 × 200; each highlighted option is
58.5px high and fully within both its listbox and the viewport. The UI visually
clamps long option labels to two lines in these narrow/short cases, while the
full identifier remains the option's text and accessible name. At 180 × 380
CSS px (DPR 2), the bounded listbox is 126 × 140 CSS px; all three options are
in the scrollable list, not simultaneously visible. Before/after captures use the same actual 180 × 190 routes; “before” temporarily
restores the prior long-wrapped option rendering and 40vh popup limit, while
“after” uses the new short-label layout:

| Actual dialog route | Before (light) | After (light) | After (dark) |
| --- | --- | --- | --- |
| Ollama · post-processing | [Open popup](../assets/437-provider-short-height/ollama-post-processing-autocomplete-before-180x190.png) | [Open popup](../assets/437-provider-short-height/ollama-post-processing-autocomplete-after-180x190.png) | [Open popup](../assets/437-provider-short-height/ollama-post-processing-autocomplete-dark-after-180x190.png) |
| Ollama · agent-mode | [Open popup](../assets/437-provider-short-height/ollama-agent-mode-autocomplete-before-180x190.png) | [Open popup](../assets/437-provider-short-height/ollama-agent-mode-autocomplete-after-180x190.png) | [Open popup](../assets/437-provider-short-height/ollama-agent-mode-autocomplete-dark-after-180x190.png) |
| OpenAI-compatible · post-processing | [Open popup](../assets/437-provider-short-height/openai-compatible-post-processing-autocomplete-before-180x190.png) | [Open popup](../assets/437-provider-short-height/openai-compatible-post-processing-autocomplete-after-180x190.png) | [Open popup](../assets/437-provider-short-height/openai-compatible-post-processing-autocomplete-dark-after-180x190.png) |
| OpenAI-compatible · agent-mode | [Open popup](../assets/437-provider-short-height/openai-compatible-agent-mode-autocomplete-before-180x190.png) | [Open popup](../assets/437-provider-short-height/openai-compatible-agent-mode-autocomplete-after-180x190.png) | [Open popup](../assets/437-provider-short-height/openai-compatible-agent-mode-autocomplete-dark-after-180x190.png) |

The [OpenAI-compatible keyboard-flow GIF](../assets/437-provider-short-height/openai-compatible-keyboard-flow-180x190.gif)
shows the actual dialog route from closed field through popup navigation to
Enter selection at the compact viewport; the dialog content is scrolled to bring
the model field into view, and the short viewport leaves adjacent lower content
behind the open popup. The agent-mode title wraps to fit its 156px shell. These
are synthetic provider results and browser rendering/keyboard checks, not
endpoint behavior, secure-fetch validation, native persistence, packaged
WebView, or AT evidence.
For both free-solo branches, Chromium's AX tree exposes a labelled `Model`
combobox, its expanded state, the controlled listbox, and the complete synthetic
model identifiers as option names despite the visual two-line clamp. The
180 × 190 geometry and active-option visibility were repeated in all four
provider/dialog routes with `mui-mode=dark` initialized before navigation; the
computed scheme was dark and the 64px popup bounds stayed unchanged. This is not
a contrast measurement. Chromium's computed semantics and colors are not
screen-reader evidence.

The harness now accepts `locale=` to exercise the real translated catalog. At
180 × 190, the Ollama branch was rendered in all ten supported locales across
both dialog shells (20 combinations): all 20 kept the active option inside the
popup and viewport, with no page-level horizontal overflow or browser errors.
The smallest content viewport was 64px for German agent mode; the screenshot
[shows its open picker](../assets/437-provider-short-height/ollama-agent-de-after-180x190.png).
Chromium's AX tree exposed each localized `Model` name, expanded combobox,
controlled listbox, and complete synthetic option names in the ten-locale
post-processing check. This is browser-tree evidence, not native AT evidence.
The same German route showed the old `Modelle durchsuchen...` placeholder
truncated in its 77px input. The visual placeholder is now a shorter translated
`Search`, while `aria-label` keeps the complete localized `Search models...`
name. The 77px field remains horizontally contained for all ten locales; the
[before](../assets/437-provider-short-height/openrouter-post-processing-de-placeholder-before-180x190.png),
[light after](../assets/437-provider-short-height/openrouter-post-processing-de-placeholder-after-180x190.png),
and [dark after](../assets/437-provider-short-height/openrouter-post-processing-de-placeholder-dark-after-180x190.png)
captures record the clipped-to-readable change.

The 180px cases approximate the narrower CSS layout available at higher zoom;
they do **not** constitute genuine browser-zoom verification (the headless
browser's zoom controls/profile preference did not change its layout viewport).
Actual browser zoom and packaged WebView/assistive-technology verification
remain open. The expanded picker now keeps a stable disclosure button and
`aria-controls`/`aria-labelledby` relationship; component tests and both real
dialog routes verify the same trigger remains mounted through expand, Escape,
and selection. The model-selection `aria-pressed` mismatch still needs a
considered interaction redesign; do not mistake the new disclosure semantics
for a resolution of the selected-state issue.

On 2026-12-05, a direct keyboard pass on the actual post-processing/OpenRouter
route at 180 × 190 CSS px (DPR 2), German locale, and the synthetic 80-model
catalogue confirmed the collapsed trigger opens with the localized search field
focused. Tab moved through the search clear button and the virtualized list's
scroll region to the first model button; its focus outline and 88 × 41 CSS px
bounds were inside the dialog viewport. The
[focused-row still](../assets/437-provider-short-height/openrouter-keyboard-first-model-focus-de-180x190.png)
records this state. Enter selected that model, collapsed the picker, kept the
parent dialog mounted, updated the trigger's selected text, and returned focus to
the trigger; Escape separately collapsed the picker with the same focus return.
No browser page or console errors appeared. This follows the APG's native-button
Enter/Space activation and focus-return guidance ([WAI-ARIA APG Button Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/button/)); it is a Chromium preview and fixture interaction, not packaged-WebView, screen-reader, endpoint, persistence, or actual-provider evidence. At this extreme width the row text is visually truncated; its full button text remains in the DOM, but this pass did not validate native AT announcement or model discoverability. The selected-state `aria-pressed` mismatch remains unresolved.

| Runtime instance | Current evidence | Still open |
| --- | --- | --- |
| Writing-style selection in `AppStylingLayout` and `AppStylingRow` | Source uses `ToneSelect` in the default-style header action and each per-app row. `ToneSelect.test.tsx` covers visible/visually hidden labels and list labelling, custom-style post-processing status, global-style restrictions, New style action/target propagation, selection without editor activation, disabled state, tooltip dismissal, and the MUI Select's Escape dismissal/focus return inside a real MUI `Dialog` shell without closing that parent or changing its selected value, consistent with the [APG select-only combobox pattern](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/). During this review, the New style command was moved out of the Select listbox options into a distinct, labelled “Manage styles” menu alongside editable styles; creation remains available when no styles are editable. `app-styling-off-state.test.tsx` mounts the real `AppStylingRow` and verifies the menu's `aria-labelledby` combines “Manage styles” with the target-specific “Writing style for Slack” name and exposes creation/edit actions. The menu label has translations in all ten locales. This keeps the listbox limited to tone values instead of disguising a command as an option, consistent with the [APG listbox pattern](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/). The shared `MenuPopover.keyboard.test.tsx` tests keyboard navigation/adjacent actions and Escape dismissal with focus restoration, consistent with the [APG menu-button pattern](https://www.w3.org/WAI/ARIA/apg/patterns/menubutton/). Keyboard opening still relies on native button activation and has not been tested in a packaged WebView. | No complete styling-page route, compact/zoomed geometry with long style names, or packaged WebView/AT verification. The shell tests do not verify native WebView keyboard/screen-reader behavior or selection persistence in the actual styling route. |

The OpenRouter picker is materially different: it renders a virtualized set of
independent model-selection buttons with sibling favorite-action buttons, not a
listbox. The [WAI-ARIA APG listbox pattern](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/)
warns that listbox options cannot expose interaction with nested buttons; do not
add listbox roles as a shortcut. The [APG grid pattern](https://www.w3.org/WAI/ARIA/apg/patterns/grid/)
is the relevant alternative to investigate if the paired row actions need
composite navigation. The [APG button pattern](https://www.w3.org/WAI/ARIA/apg/patterns/button/)
defines `aria-pressed` for a fixed-label, two-state toggle; the picker instead
represents a mutually exclusive choice, for which the [radio-group pattern](https://www.w3.org/WAI/ARIA/apg/patterns/radio/)
is the standard. Treat the current `aria-pressed` model state as a semantic
mismatch to resolve, not as verified good semantics. Do not make a piecemeal
`role="radio"` change: the rows also contain favorite-action buttons and are
virtualized, so a correct radio/grid redesign needs end-to-end focus, selection,
keyboard, and assistive-technology behavior. For this audit increment, retain
the native separate button actions and explicit Tab/Shift+Tab traversal; the
[APG keyboard-interface guidance](https://www.w3.org/WAI/ARIA/apg/practices/keyboard-interface/)
distinguishes Tab movement between independent components from arrow-key
movement inside a chosen composite. Track the selection-state redesign as an
explicit follow-up rather than claiming it is resolved. Verify native
Enter/Space activation and recycled-window traversal in target WebViews.

A deeper APG review favors a **layout grid** over a radio group for the eventual
composite: the [APG layout-grid examples](https://www.w3.org/WAI/ARIA/apg/patterns/grid/examples/layout-grids/)
include scrollable search results and collections of paired actions; each action
keeps its native widget semantics in its own cell, while arrow keys navigate the
widgets and Tab enters/leaves the grid once. Applied here, each model row could
have a model-selection cell plus a favorite-action cell, and single selection
could be expressed on the selected row with `aria-selected` rather than the
model button's incorrect `aria-pressed`. Because virtualization removes rows
from the DOM, that design would also need total `aria-rowcount`, correct
`aria-rowindex`, column names, a short instruction/entry point, and complete
Left/Right/Up/Down/Home/End/Page/Ctrl+Home/Ctrl+End behavior that scrolls before
focusing recycled buttons. The APG explicitly labels its example illustrative
and calls for assistive-technology testing. This repository/browser harness has
no packaged-WebView or native-AT test path; do not treat a browser AX-tree pass
as sufficient validation to ship that new composite. For this increment keep
the existing native buttons and verified tab handoff, leave the semantic
mismatch explicitly open, and make a two-column virtualized layout grid the
preferred redesign candidate once it can be tested with target AT rather than
papering over the state with `role="radio"`.

The [APG disclosure pattern](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/)
expects an operable button whose `aria-expanded` state reflects the visible
content. The earlier source shape replaced its trigger during expansion and had
no stable disclosure relationship. The 2026-12-05 follow-up keeps one trigger
mounted, gives it `aria-expanded` and a stable `aria-controls` target, and labels
the controlled region from that trigger. The picker suite asserts the relation
and hidden/expanded state; Chromium browser runs confirm the same element remains
in place through open, Escape, and model selection in both dialog shells. This
resolves the disclosure relationship in web preview/source tests, but packaged
WebView and AT behavior remain unverified.

On 2026-12-05, the focused provider-picker, complete provider-dialog shell,
microphone/onboarding, styling-selector/menu, shared MenuPopover/handoff/keyboard,
conversation-row, locale-completeness, and discovery suite passed **17 files /
136 tests**.
Desktop typecheck and full lint passed, as did targeted formatting and
`git diff --check`. After the semantic category-heading adjustment, the picker
and `ApiKeyList` route suites were rerun: **2 files / 50 tests passed**, followed
by typecheck, lint, formatting, and whitespace checks. Expected logs include the
Mic Check cancellation path,
React Router future flags, jsdom's unsupported canvas measurement in tooltip
tests, and an existing `TouchRipple` act warning in `AIAgentModeDialog.test.tsx`. These results verify the
listed fixtures, not packaged WebViews, native button keyboard activation, live
provider responses, real-device behavior, or the remaining per-instance overlay
queue.

## Completion ledger required for each runtime instance

Record trigger/route and task; default, loading, empty, selected, disabled, error,
retry and success states where applicable; all controls and long content; pointer,
keyboard, Escape, focus, dismissal and return; name/description; light/dark, small
windows and scaling; visible outcome and persistence boundary; finding, fix, test,
screenshots/GIF, environment, and any explicit not-applicable or blocked reason.
Link to a dated, versioned observation rather than marking a row complete from
source text alone.

## Shared context-menu focus model — partial audit, 2026-12-05

Current source tracing identifies five row-level runtime call sites:
`ConversationListItem`, `ChatMessageBubble`, `DictionaryRow`, `TranscriptionRow`,
and `ManualStylingRow`; `ContextMenuProvider` additionally owns editable-text
clipboard actions. These trigger contexts share `ContextMenuSurface`, but their
individual task content, conditional actions, and visual outcomes are not all
inspected. Keep the corresponding candidate rows open.

The shared surface focused its menu container and used `aria-activedescendant`
for arrow navigation, while MUI's `ListItemButton` default left each menu item
at `tabindex="0"`. This put the rows in the page Tab order despite the
container-managed focus model. A regression first reproduced the `0` value;
`ContextMenuSurface` now sets each menu item to `tabIndex={-1}`. The focused
jsdom regression checks rendered row attributes, and six focused suites passed
29 tests for surface focus, arrow navigation/activation, disabled items,
Escape/Tab dismissal and focus return, scroll reveal, and edge positioning.
See [dated interaction evidence](overlay-interaction-evidence.md#shared-context-menu-keyboard-focus-model-2026-12-05).

A follow-up source pass found a separate shared semantics defect: these surfaces
render `role="menu"` without an accessible name. Unlike the `MenuPopoverBuilder`
menus, a right-click context menu has no menu-button trigger to reference. The
hook now accepts an optional localized purpose label and defaults to localized
“Context menu”; every production row and editable-text provider passes that
name to the surface. The fallback also names direct shared-component uses.
Component tests verify the default/custom labels, the provider path, and each
row-family render. The label follows the WAI-ARIA menu examples' requirement to
name the menu even when focus is managed with `aria-activedescendant` ([APG
example](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/examples/menu-button-actions-active-descendant/)).

The focused context-menu suites plus the chat, dictionary, transcript, and
styling row tests passed **154/154** after the naming change. A subsequent
focused rerun after adding explicit accessible-name assertions to ChatMessageBubble
and DictionaryRow passed **81/81** across seven component suites; a second
seven-suite pass covering the row families plus MenuPopover naming/keyboard/handoff
and ConversationListItem's accessible relationship passed **72/72**. Desktop
TypeScript and WebDriver TypeScript checks passed, as did formatting, whitespace,
and catalog completeness checks. The localized `context_menu` value is present
in all ten supported catalogs. Native WDIO `contracts.spec.ts` passed **9/9**,
including a real WebKit right-click on one History row context menu, its
accessible name, End-to-Delete navigation, viewport-bounded menu geometry,
Escape, and focus return; it also verifies W3C Space opens the History Options
menu and Escape returns to its trigger. This geometry check used the
current/default viewport, not a compact-size matrix. The exploratory binary is
still preview/debug, and no screen reader was used. These checks close two shared
defects in the component contract, not actual browser Tab movement,
production-package or AT evidence, nor a per-caller visual/task audit. Verify
each row context's trigger, available actions, long labels, errors, and
pointer/keyboard dismissal before closing the inventory.

### Current caller/action map — discovery reconciliation, not completion

| Runtime caller family | Purpose and conditional actions | Existing tested states | Still open |
| --- | --- | --- | --- |
| `ContextMenuProvider` editable-text menu | Cut, Copy, Paste, Select All; Cut/Copy depend on a captured selection; non-editable targets keep the platform menu. | Input with/without selection; contenteditable target classification; provider beats a row's Delete action on an editable field. | Real clipboard permissions/operations, every supported text host, localized accelerator labels, native menu presentation and AT. |
| `ConversationListItem` per conversation row | One destructive “Delete conversation” action; right-click inside editable descendants yields to the clipboard menu. | Menu content and delete callback; actual named More-options button is separately checked as a button control. | Deletion confirmation/undo policy, repeated row instances, compact geometry, selected/hovered/long-title states, native context invocation and AT. |
| `ChatMessageBubble` per rendered message | Copy message when non-empty; Edit and resend only for user messages; no menu for a filtered empty assistant bubble or editable descendant. | Non-empty user menu and its accessible name, empty-user menu omits Copy, copy operation, edit/resend including its confirmation and failure recovery. | Assistant/tool/streaming combinations, repeated messages, native layout/theme/localization, and pointer/focus feedback for every row type. |
| `DictionaryRow` per local term | Delete for local terms only; organization-managed terms have no row menu; editable fields defer to the provider. | Local Delete, managed-term omission, editable-field clipboard precedence, delete callback. | Long terms, error/undo presentation, all text-entry selection variants, native WebView, compact geometry, theme and AT. |
| `TranscriptionRow` per History record | Copy text, Copy ID, Details, Retranscribe, Delete; Retranscribe is disabled in-flight and omitted without stored audio. | Full verb ordering, pending and no-audio variants, Delete callback, plus one native History row right-click including label/focus/End/Escape/bounds. | Other records/states, remote-transfer variants, localized and long transcript geometry, theme/compact-size matrix, destructive error/undo, native persistence and AT. |
| `ManualStylingRow` per style | Shared action descriptors drive context and More-options menus; Edit/Delete depend on writability, prompt view on profile origin, Deselect on active-style count. | Delete confirmation/cancel/pending/failure; More-options menu name, initial focus, End and Escape; context-menu label. | Exact context-menu action matrix across read-only/global/one-vs-many active styles, edit/view outcomes, long names, compact/theme/native/AT behavior. |

Rows describe component families, not the number of rendered instances. The
checks in the fourth column are component/browser test results, not evidence
that every route's individual live instance has been opened and visually
inspected. Use them to avoid redundant regressions, then do the remaining
instance-by-instance layout and state audit.

## MUI Select popup-name audit — partial caller reconciliation (2026-12-05)

A pass through all 18 direct MUI `<Select>` JSX sites found an important
combobox-versus-popup distinction. In the installed MUI 9.3.1 `SelectInput`,
`aria-label` is put on the trigger `role="combobox"`, while the popup `role="listbox"`
gets `aria-labelledby={labelId}`. Therefore a correctly named trigger using
`inputProps={{ "aria-label": ... }}` still does not name that popup listbox.
MUI's [Select documentation](https://mui.com/material-ui/react-select/#accessibility)
requires an accessible name for the Select input and demonstrates visible-label
association through `InputLabel` + `labelId`; the WAI-ARIA
[Listbox pattern](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/) describes
the opened popup as a separate listbox widget. This is a source/DOM contract
finding; no screen reader was available to assess actual announcement phrasing.

Added `withSelectListboxLabel`, a small MUI `MenuProps` adapter that preserves
existing menu paper settings and adds the same localized purpose label to
`slotProps.list`. Applied it to the shared `SettingSelect` wrapper (13 call sites)
and the direct Select families whose triggers relied on `aria-label`:
`AppKeybindingsDialog` (four default/per-app insertion and paste controls),
`DictationLanguageDialog` (one dynamically numbered selector per row), and
`MultiDeviceDialog` (role, platform and active-receiver selectors). Direct
`Select`s already using `labelId` retain MUI's built-in listbox association.
The regression scanner parses every imported MUI Select in component TSX,
checks trigger and popup names separately, handles aliases, and includes empty
and missing-name fixtures. It is not a browser accessibility-tree scanner and
does not establish that dynamic `labelId` targets or translated strings render
correctly in every route. Re-running the broader discovery parser found **19**
syntactic MUI `Select` sites, of which **18** are in product component sources
and one is the development-only scenario selector in `preview/PreviewRoot.tsx`;
the focused static audit intentionally scans the 18 component sites, not that
preview harness control. The two counts are source candidates, not runtime
instance totals.

### Direct MUI Select caller reconciliation

These 18 source tags represent more runtime instances where rows repeat. The
ones with `labelId` use MUI's built-in input/listbox relationship; controls
without it use the shared popup-name helper. This table records source-to-route
mapping, not a claim that every dropdown instance has been visually driven.

| Source site | Runtime context(s) and number of source callsites | Existing coverage / remaining instance work |
| --- | --- | --- |
| `TranscriptionsPage.tsx` | Two selects in the Import audio dialog: style and language. | Trigger labels are visible `InputLabel`/`labelId`; dialog route, option set, repeated imports, compact view and native popup behavior remain part of the Import audio row. |
| `RetranscribeDialog.tsx` | Style (conditional on available styles) and language selects. | Both use visible label associations; inspect the no-style and populated states, selection outcomes, dialog focus, compact geometry and native behavior per route. |
| `ToneSelect.tsx` | One style listbox; instantiated by `AppStylingLayout` for the default style and `AppStylingRow` for app-specific styles. | Existing tests cover label/list association, Escape containment, style selection and separate management menu. Each caller context and its read-only/disabled/AI-off states still require individual geometry and localization review. |
| `SettingRowControls.tsx` → `SettingSelect` | One shared MUI Select implementation with **13** caller JSX sites: 9 in `LocalStyleProfilesSettings`, plus `VoiceActivationSettingsSection`, `DictationSettingsPage`, `PillLocateModifierSetting` and `PillLoadingIndicatorSetting`. | Type-required trigger labels and the same-name popup helper apply to every caller. Current caller tests open all thirteen `SettingSelect` callsites in their relevant route/conditional configurations, assert each listbox name and non-empty option names, and exercise a selection or selected-option close: nine instances in `LocalStyleProfilesSettings` across prose/list-based profiles, plus voice-activation sensitivity, dictation language, pill-position modifier and pill loading indicator. Voice activation verifies High reaches the setting callback while its dialog stays open; dictation verifies French reaches the preference callback; pill placement and loading verify their selected values. These JSDOM tests verify popup naming and interaction wiring only, not visual layout or complete states. Each caller still needs visual geometry, theme, localization, long-option and native-WebView inspection; shared-wrapper tests do not complete those audits. |
| `OpenRouterProviderRouting.tsx` | One “Add provider” select, shown when providers are available to add; can repeat per API-key card. | Visible InputLabel and `labelId`; loading/error/empty, per-card configuration, and selection/write result remain open. |
| `MultiDeviceDialog.tsx` | Device role and platform in Pair device; Active receiver in sender settings. | A single real route test opens Role and Platform in the Pair device dialog, asserts their individual popup names and Escape containment, then separately opens Active receiver and checks its popup name/long option. Device-form persistence boundaries are covered separately. Pair/invite route combinations, short-window menu positioning, write failures, native UI and AT remain open. |
| `DictationLanguageDialog.tsx` | One language Select for each configured language row; rows can be added/removed. | The numbered names are unique; current test opens Language 2, confirms listbox label, Escape and focus-safe row removal. Exercise more than two rows, available-language option geometry, reordering/conflict/deletion and compact/native cases. |
| `AppKeybindingsDialog.tsx` | Four controls: default insertion/paste and per-app insertion/paste; the per-app pair repeats per target. | Current test opens all four control variants (default insertion/paste and per-app insertion/paste) and checks a second app's insertion popup too; every popup name is asserted, and Escape leaves the dialog open. It checks responsive row CSS. Exercise option/action outcomes, typing/paste branches, additional targets and actual compact/theme layouts. |
| `AITranscriptionConfiguration.tsx` | Processing device and transcription model when local processing is active. | Both use visible labels/`labelId`; exercise missing/loading devices, model changes, API/local switch, large option names, keyboard selection and per-dialog shell. |
| `MicrophoneSelector.tsx` | One shared selector mounted in `MicrophoneDialog` and onboarding `MicCheckForm`. | Existing tests cover distinct mount paths and real MUI popup selection; synthetic browser evidence records narrow menus. Real device hotplug, native route parity and AT remain open. |

The two MUI Autocomplete source sites are separate from those Select tags:
`ApiKeyList`'s generic provider model picker, mounted in transcription or
post-processing context, and `FreeSoloModelAutocomplete`, shared by Ollama and
OpenAI-compatible post-processing branches. The OpenRouter model picker is a
third custom list surface, not an MUI Autocomplete. See the per-instance
follow-up below and existing OpenRouter evidence rather than conflating their
keyboard, listbox, async-loading or error behavior.

The real `AppKeybindingsDialog` component test opens all four default/per-app
insertion and paste selector variants (including a second app target), verifies
each popup listbox's accessible name matches its distinct combobox purpose,
dismisses with Escape, and confirms the containing dialog stays open. The
`LocalStyleProfilesSettings` DOM interaction tests exercise all nine `SettingSelect`
callsites over prose and list-based profile variants, assert the open listbox
name and non-empty option names, and dismiss by selecting the selected option.
The other four `SettingSelect` callsites now have mounted-context popup tests:
`PillLoadingIndicatorSetting` checks all five named previews and selection,
`PillLocateModifierSetting` checks all four named modifiers and selection,
`DictationSettingsPage` checks the French option and saved-language callback, and
`VoiceActivationSettingsSection` checks the High sensitivity callback without
closing its parent dialog. These are JSDOM interaction checks, not
visual/browser accessibility-tree evidence. The expanded combined focused run covering Select-name,
dialog-name, keybindings, dictionary-language, multi-device, ToneSelect,
microphone selectors, ApiKeyList and both free-solo provider pickers passed
**198/198** tests across sixteen files; desktop and WebDriver TypeScript passed.
The source search counts 18 direct MUI Select tags, 13 `SettingSelect`
callsites and two `ToneSelect` callsites; callsites can repeat per row/app
target and are not a count of live runtime instances. For the full
caller inventory and remaining geometry, locales, theme, option behavior,
native WebView and AT checks, keep these rows open and use the expanded scanner
snapshot plus the actual wrappers/route contexts. The static guard currently
covers direct MUI Select imports under `components/`; it does not follow custom
wrappers, dynamic imports or preview-only controls.

### MUI Autocomplete popup-label follow-up — GenericModelPicker

The same pass reconciled the two direct MUI Autocomplete sites. MUI's
`useAutocomplete` supplies the listbox with `aria-labelledby="${id}-label"`.
`FreeSoloModelAutocomplete` renders a real “Model” TextField label, so that
reference has a target. `ApiKeyList`'s `GenericModelPicker` intentionally has
no second visible TextField label because `ModelSetupSection` already renders
the visible “Transcription model”/“Post-processing model” heading, but its
listbox still pointed at the nonexistent generated `id-label`. Its trigger had
an `aria-label`, which did not repair that stale popup reference.

The generic picker now gives the visible section caption a per-instance id and
uses that same caption for both the input's `aria-labelledby` and the popup
listbox's `aria-labelledby`, overriding the invalid generated reference. A
component regression opens the actual generic picker with ArrowDown, verifies
the listbox name resolves to the rendered caption, and ensures the listbox no
longer points at the nonexistent id. The real Ollama and OpenAI-compatible autocomplete tests also check that the
shared free-solo listbox's generated label reference resolves to its “Model”
field label. The focused `ApiKeyList`, Ollama and OpenAI-compatible model-picker
suites passed **61/61**; desktop and WDIO TypeScript passed. These are rendered DOM relationship checks, not AT
announcement, live provider or persisted-choice validation; API provider
instances and remaining desktop overlays still need their own route/state
checks.

## First candidate reconciliation: `common/Section.tsx`

Source inspection found a blocked-state tooltip attached to a wrapper whose
reason is otherwise hover-dependent, and an enabled toggle rendered as a
clickable `Box`. These warrant keyboard and disabled-state investigation **if
the component is reachable**; source inspection alone is not a reproduced
product defect. A current source search across `apps/desktop/src` (excluding
tests and snapshots) still finds only the export in `common/Section.tsx`; there
is no direct desktop import. A workspace search finds the actual consumer in the
component catalogue: `apps/preview/src/demos/layout.tsx` renders both enabled
and blocked examples. The preview registry and generated specs also refer to it.
Those are catalogue usages, not evidence of a reachable desktop route. Static
search cannot exclude dynamic or generated imports; check the build graph before
treating it as unused. Do not modify or delete it just to close the queue. Audit the catalogue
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
now contains 169 syntactic candidates in 84 files across 746 non-test TS/TSX source files. It
includes false positives and multiple layers of some surfaces, and still misses
dynamic or differently named overlays. It is a triage aid, not the complete
inventory required by the issue or proof of individual inspection. The desktop scripts suite passed 92 tests in
11 files, including the scanner's fixtures; targeted oxlint and the Fallow
new-only gate passed. A subsequent full Turbo run included the scanner; the
exact tested tree and skips are recorded in `437-merge-blockers-and-next-cycle.md`.

#### Shared MenuPopover: direct caller discovery and name follow-up

A current-tree search found six direct `MenuPopoverBuilder` callsites; these are
component callsites, not a count of rendered instances (rows and app targets can
repeat them). Source inspection found:

| Caller / instance family | Trigger-name path and separate overlay scope |
| --- | --- |
| `ConversationListItem` | Localized “More options for {title}”; actual component test now opens its menu and verifies the menu label reference resolves to the trigger. Existing tests also inspect Delete behavior. This still is not a layout/theme/native/AT audit. |
| `AppStylingRow` | Localized “More options for {app}” (falls back to “Paste Keybind”); rendered only outside macOS and disabled without a target. The menu is separate from its adjacent `ToneSelect` listbox. |
| `ManualAddStyle` | Visible “Add Style” button, explicit label id and compact viewport fallback. |
| `ManualStylingRow` | Localized “More options for {style}”; each row also has a distinct pointer context menu, so these are two surfaces to enumerate rather than one. Its rendered action menu now has a component test for generated trigger naming, action presence, initial focus and Escape/focus return; separate delete-confirm/context-menu tests do not complete the per-state audit. |
| `ToneSelect` | The manage icon button and its menu use the composed hidden “Manage styles” and field-label reference; the select's own listbox is a separate popup instance. |
| `TranscriptionOptionsMenu` | Named Options icon trigger; native History row test covers its actual menu name, focus entry, End navigation, Escape and focus restoration. |

The shared builder now generates a trigger id only when one is missing and
labels its menu from that trigger by default; an explicit `menuAriaLabelledBy`
still wins. Nested submenus are labelled by their parent menu item. Shared tests
cover generated/explicit/nested label relationships, keyboard movement, Escape
and handoff. `ConversationListItem.accessibility.test.tsx` verifies the first
real caller's rendered relationship, and `ConversationListItem.test.ts` covers
its delete action. Other listed families and their variable rendered rows remain
open for individual state, geometry, theme, localization, native and AT checks.
Do not count the shared fix as completion of any callsite or the issue-wide
inventory.

## Tooltip semantics and hoverability — partial source reconciliation (2026-12-05)

Primary-source review found that the APG tooltip pattern is explicitly marked
work in progress with no task-force consensus. Treat its Escape, focus and
`aria-describedby` advice as draft guidance, not a settled pattern. MUI's
[Tooltip documentation](https://mui.com/material-ui/react-tooltip/) is the
applicable implementation guidance: with default `describeChild={false}`, a
string title labels an otherwise unnamed child; use `describeChild` when a
trigger already has visible text or its own accessible name so the title is a
description. Inspection of the installed MUI 9.3.1 implementation confirms that
it puts the title in `aria-label` by default and sets `aria-describedby` only
while open in describe-child mode. The same MUI docs explicitly warn that
`disableInteractive` fails WCAG 2.2 SC 1.4.13's hoverable condition. The WCAG
[Understanding SC 1.4.13](https://www.w3.org/WAI/WCAG22/Understanding/content-on-hover-or-focus.html)
requires content shown on hover to remain available as the pointer moves onto
that content, unless an applicable exception holds.

A source audit removed `disableInteractive` from seven MUI Tooltip paths:
`OverflowTypography`, `StatusTooltip`, the blocked `Section` wrapper, the two
StylingDialog/ManualAddStyle action/help tooltips, and ToneSelect's Manage
styles trigger. This is an implementation correction, not proof of WCAG
conformance or full pointer behavior. It also removed three redundant tooltip
surfaces: ToneSelect's global-style icon repeated the same reason already
visible beneath the option label; ManualAddStyle's last-selected icon repeated
its visible menu subtitle; and its organization icon repeated the other visible
subtitle; the tooltip/button lived in `ListTile.trailing`, which current
MenuPopover list-item rendering omits. The two icons remain decorative source
values, while the explanatory text stays in the menu row. A focused menu test verifies both reasons remain visible and no
nested button is exposed. This reduces the refreshed candidate parser from 173
to **170** source sites; source counts are not runtime instances.

`ActivityHeatmap` used to place a tooltip over neighboring 10px days and had to
retain `disableInteractive` because the popper intercepted pointer sweeps. To
remove that known hoverability conflict, the popper was replaced by a persistent
inline day-detail readout outside the grid. Pointer hover, touch start/click,
and keyboard navigation update the same visible text; it remains after pointer
leave, updates when another day is entered, and Escape clears it. The existing
and revised tests verify adjacent-day changes, no tooltip overlay, persistent
readout, touch selection, keyboard announcement and Escape. This addresses the
specific overlapping-popper design, but JSDOM events do not verify real pointer
geometry; full browser positioning, all themes/locales, packaged WebView and
assistive technology remain open. Do not claim conformance from this component
test alone.

Current source-to-runtime map (candidate sites may render repeatedly):

| Source implementation | Current caller/instance family | Coverage / still open |
| --- | --- | --- |
| `ConditionalTooltip` | `SettingSummaryRow` summary rows when their explanation is enabled. | Wrapper passes MUI props through; verify each condition, route, focus and compact rendering. |
| `OverflowTypography` | `ListTile` rows and chat message parts; repeated list/message instances and only when content is clipped. | Component test checks standalone focusability and prevents a nested tab stop in rows. Long/localized text, `describeChild` name/description behavior, edge anchoring and repeated live contexts remain open. |
| `StatusTooltip` | `DictionaryRowActions`, `ManualStylingRow`, and `StylingDialog`; one icon-button trigger per visible status. | Button name, focus-persistent pointer behavior, blur and hover reopening tested in `StatusTooltip`/caller suites; a new MUI-interactive regression moves the pointer from the trigger onto the tooltip and confirms it stays mounted. Click/Escape, theme, geometry and each caller's long status remain open. |
| `ActivityHeatmap` | One chart with hundreds of 10px day cells; hover, touch and keyboard selection update a persistent inline detail below the grid (no popup per cell). | Component tests cover adjacent-day updates, persistence after pointer leave, no tooltip overlay, touch selection, keyboard-day announcements and Escape dismissal. Real browser pointer geometry, narrow/zoomed layouts, themes, native WebView and AT remain open. It is no longer a MUI Tooltip candidate in the refreshed syntax scan. |
| `GettingStartedList` | Each checklist item's optional information button. | Test covers keyboard focus, accessible name and explanation. Verify all item content, narrow layout and pointer-hover handoff. |
| `HomeAnalyticsGrid` | Speed metric help on its focusable metric card. | `describeChild` keeps the help supplementary. The focusable metric wrapper now has `role="group"` and the name “Dictation speed”; the HomePage odometer component test asserts those rendered attributes. Native WebKit exercised the existing speed tooltip text, live `aria-describedby`, pointer transfer and Escape from focused trigger, but the app embeds the pre-change frontend, so browser-computed semantics for the new group/name remain unverified. Compact widths/themes and other metric states remain open. |
| `SenderReceiverChip` | Zero, one or two sender/receiver status chips depending on remote-device state. | `describeChild` preserves the chip's visible name; component test checks focus announcements. Verify both simultaneous statuses, state changes and narrow header geometry. |
| `ApiKeyList` | Shared key-card Edit/Delete action tooltip, repeated per API-key card. | Child button has the same purpose-specific `aria-label`; focused action remains open across pointer leave and dismissal. Verify disabled/pending, all provider card variants and compact/action-row geometry. |
| `ProviderFormFields` | Optional “Include /v1 path” help button. | `describeChild`, association with the visible setting, focus and activation explanation covered by component tests. Long localized popup geometry and route-level conditions remain open. |
| `StylingDialog` | Managed-style status icon and Edit action in the title area. | Status and focused Edit-label behavior covered. Verify hoverable tooltip pointer crossing, read-only mode, small dialog geometry and both themes. |
| `ToneSelect` | One Manage styles icon-button tooltip shared by default and per-app style pickers; former global-style hint removed as redundant. | Style list/manage-menu tests cover selection and Escape containment. Verify tooltip/menu handoff, disabled states, per-app labels and narrow placement. |
| `TranscriptionOptionsMenu` | `HistoryActionTooltip` wraps Copy, Retranscribe (when available), and Options actions per History row. | History native smoke covers the distinct Options menu, not each adjacent action tooltip. Verify all action labels, pending/no-audio state, pointer crossing and row geometry. |
| `Section` source component | No current application import or callsite found under `apps/desktop/src`; source-only blocked-tooltip candidate. | Treat as currently unreachable, not as an inspected runtime instance. Remove or retain only with a concrete caller. |
| `PreviewRoot` | Development-only preview scenario selector/help. | Harness controls are outside the product-component runtime inventory. |

This map is a starting reconciliation, not a complete tooltip audit: it does not
cover every route, content variant, interaction or rendered repetition. The
focused eleven-file tooltip/consumer plus SignIn email-dialog set passed
**93/93** after replacing the ActivityHeatmap tooltip with a persistent inline
detail and adding pointer handoff coverage. Desktop and WebDriver TypeScript, targeted Oxlint,
Prettier and whitespace checks must be read from the latest verification log,
not inferred from this source mapping. No actual screen reader was used.

## Shared `DialogTitleWithClose` runtime reconciliation

Issue #437 names `DialogTitleWithClose` explicitly. Current source search finds
seven JSX uses in seven files, with the shared backup shell mounted by two dialog
families (eight known runtime families total). The helper supplies a localized
Close button, preserves a caller-provided title ID, and uses Lucide X. Its
`closeDisabled` prop has no current callsite; that source branch is not a live
runtime state. Do not count the helper definition itself as another dialog.

| Caller/runtime family | Existing evidence | Still open |
| --- | --- | --- |
| `AddTermDialog` — add terms and replacement modes | Real dialog title/name contracts, form state, unsaved-discard path and native replacement workflow have tests/evidence. | Individual title/close-button spacing with both modes, long translations, themes and compact sizes. |
| `AudioDialog` | Dialog name and close behavior; slider behavior, browser and native smoke are documented separately. | Header sizing with long locale text across compact window/theme combinations. |
| `AIPostProcessingDialog` | Provider picker is mounted inside the complete shell; Escape containment and accessible dialog title are covered. | Close-action placement with every provider/loading/error state and localized long header. |
| `AIAgentModeDialog` | Provider picker is mounted inside the real shell; nested warning dialog and Escape boundaries have synthetic browser evidence. | Main header fit with power-mode/provider states and localized long title at compact dimensions. |
| `BackupDialogShell` → Create backup | Real component tests cover dialog workflow and creation states. | Header close disabled/pending behavior is not a live state today; inspect compact geometry and long filenames. |
| `BackupDialogShell` → Restore backup | Real component tests cover restore selection and confirmation. | Repeated list/error/confirmation states and header sizing across themes/window sizes. |
| `TranscriptionsPage` → Import audio | Runtime dialog-name check and compact Import audio evidence. | Title/close alignment in drop, loading, validation and selection states at narrow widths/locales. |
| `SignInAccountStep` → email sign-up | New component test mounts the real Dialog and shared title row, resolves `aria-labelledby` to “Create your account”, then checks Close and Escape notify the owner, remove the dialog after rerender, and return focus to its opener. Login form and surrounding onboarding layout are mocked. | Verify submit/loading/error with the real LoginForm, unsaved-input close policy, narrow layout and localization. |

This reconciles helper callsites and distinct use families, not every dialog
state or visual composition. The shared title row must not imply that dialogs
with different task content should have identical bodies; follow the issue's
per-task hierarchy requirement.

## Direct MUI Dialog accessible-name source pass (2026-12-05)

The WAI-ARIA APG [modal dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)
requires each dialog to be named by `aria-labelledby` referencing a visible
title or by `aria-label`. Reviewing installed MUI **9.3.1** clarified an
important implementation detail: `Dialog` calls its `useId` helper with any
explicit `aria-labelledby` value, puts the resulting id on the dialog paper,
and provides that id through `DialogContext`; a descendant `DialogTitle`
consumes it as its default `id`. Thus a normal `<Dialog><DialogTitle>…</DialogTitle>`
gets a programmatic name in this installed version without a handwritten
`aria-labelledby`. The helper can also be overridden explicitly when a dialog
uses a custom title surface.

The initial source-only review looked for literal `aria-labelledby` attributes
and incorrectly treated the MUI-generated title relationship as missing. No
such implementation gap was found. Extra explicit IDs briefly added during that
review were removed; the existing shared and direct MUI title patterns remain
unchanged. Preserving that correction matters because a source grep for literal
ARIA props is not a valid runtime name audit.

The existing [`dialog-accessible-name.test.ts`](../../apps/desktop/src/components/common/dialog-accessible-name.test.ts)
parses component TSX and checks each dialog's title/label strategy separately,
including empty labels, sibling/nested dialogs and dangling explicit references.
It is still source-contract coverage, not rendered accessibility-tree proof.
Runtime assertions cover MUI's emitted `aria-labelledby`/title-id relationship
in AppKeybindings, MultiDevice's main, pair and invite dialogs, AI transcription,
Changelog across locale changes, Change password, Profile and Transcription
details. The MemoryRouter test for `PromptLeave` checks its generated name,
`aria-modal`, Escape-as-Stay behavior, unchanged route and focus return.

Added the shared test helper `apps/desktop/test/helpers/dialog-accessibility.ts`.
It requires every `aria-labelledby` reference to resolve to non-empty text inside
the dialog. API-key deletion now checks its visible "Delete API key" title.
The Tone editor checks both "Create style" and "Edit style". Retranscribe checks
its "Retranscribe" title on the existing configuration workflows. The three
component suites passed **91/91** after these additions. These DOM tests do not
compute the browser's accessible name or replace an accessibility-tree or
assistive-technology test. As a stronger browser-level cross-check, an exploratory
WebDriver run against the actual preview app queried the computed WAI-ARIA role
and label: the History row menu resolved to `menu` / `Context menu`, and Audio's
modal resolved to `dialog` / `Audio`. This used Chromium 156 with ChromeDriver
152 and `--disable-build-check`, so keep it as exploratory evidence rather than
a version-matched regression result. The native WebKit contract now also calls
`getComputedRole()` and `getComputedLabel()` for those same two overlays; those
new assertions have TypeScript/lint validation but the native contract has not
yet been rerun with them. Neither check establishes screen-reader output. The
source contract passed **8/8**. After restoring that test and removing redundant
literal IDs, the earlier 12-file component/title set passed **167/167**; the
post-restore subset passed **27/27** across the source test, AppKeybindings,
MultiDevice and PromptLeave.

No real screen-reader run occurred. Per-instance content/state, nested
confirmation surfaces, close/focus policy, title length, compact layout,
locales, themes, native WebView and AT remain in the queue. Do not treat source
name wiring or DOM assertions as runtime accessibility sign-off.

## Runtime inventory reconciliation, 2026-12-26

This section reconciles the issue #437 starter list, the expanded source scan and
the historical queue against the actual runtime tree. It is keyed by the surface
a person meets, together with its trigger and owner, not by component file. It is
a reconciliation record, not a completion claim. A surface marked partial has
fixture or jsdom evidence only; a surface marked open has candidate discovery and
no per-instance interaction record.

Scan refresh on the merged tree: `node apps/desktop/scripts/overlay-discovery.mjs`
reports **169 syntactic candidates in 84 files among 754 non-test TypeScript
files**. The scan is candidate discovery. The following real surfaces are absent
from it, which is why absence is not exclusion:

- `common/ContextMenu.tsx` re-exports `common/ContextMenuSurface.tsx`. The runtime
  overlay is `ContextMenuSurface`, and the app-wide clipboard menu reaches it
  through `useContextMenu`.
- `settings/OpenRouterModelPicker.tsx` wraps `GenericModelPicker` and has no
  `<Dialog>` or `<Popover>` of its own. It is one picker family reached from
  `settings/ApiKeyList.tsx:677`.
- `settings/ClearLocalDataDialog.tsx` mounts from the root host
  `root/AppWithLoading.tsx`, not from a settings page.
- `common/DialogTitleWithClose.tsx` is a dialog title subcomponent, not an overlay.

### Issue starter list reconciliation

Status values: `partial` means fixture or jsdom evidence exists and native,
device or assistive-technology coverage does not. `shared` means a primitive whose
consumers still need per-instance checks. `renamed` means the named component no
longer exists. `open` means candidate discovery only.

| Issue surface | Runtime owner and trigger | In scan | Status |
| --- | --- | --- | --- |
| `AudioDialog` | Dictation settings, Audio row | yes | partial: [audio short window](437-audio-short-window-evidence.md), [native smoke](437-native-webdriver-smoke.md) |
| `MicrophoneDialog` | Dictation settings, microphone row | yes | partial: [compact evidence](437-microphone-dialog-compact-evidence.md) |
| `AITranscriptionDialog` | Settings provider configuration | yes | partial: shared provider dialog |
| `AIPostProcessingDialog` | Settings provider configuration | yes | partial: shared provider dialog |
| `AIAgentModeDialog` | Settings provider configuration | yes | partial: shared provider dialog |
| `AppKeybindingsDialog` | Settings, shortcuts | yes | partial: [interaction evidence](overlay-interaction-evidence.md) |
| `ShortcutsDialog` | Settings, shortcuts | yes | open |
| `StyleHotkeysDialog` | Settings, writing styles | yes | partial: save-focus and error sections |
| `DictationLanguageDialog` | Settings, dictation language | yes | partial: save-focus section |
| `PersonalApiKeyDialog` | Renamed. Provider API keys now live in `settings/ApiKeyList.tsx:1700`, reached from the transcription, post-processing, agent mode and Your Models surfaces | no | renamed: partial via `ApiKeyList` |
| `ProfileDialog` | Root header profile button | yes | partial: profile focus and compact editor |
| `ChangePasswordDialog` | Profile, change password | yes | partial: pending focus and reset error |
| `ClearLocalDataDialog` | Root host `root/AppWithLoading.tsx` | no | partial: clear-dialog string errors |
| `DeleteAccountDialog` | Profile, delete account | yes | partial: pending focus and failure feedback |
| `DiagnosticsDialog` | Settings, diagnostics | yes | partial: scroll and in-flight export |
| `MultiDeviceDialog` | Settings, multi-device | yes | partial: save, pairing and restart sections |
| `OllamaModelPicker` | `ApiKeyList` provider row | yes | partial: picker section |
| `OpenAICompatibleModelPicker` | `ApiKeyList` provider row | yes | partial: timeout section |
| `OpenRouterModelPicker` | `ApiKeyList.tsx:677`, wraps `GenericModelPicker` | no | partial: routing and complexity note |
| `AddTermDialog` | Dictionary header action and empty-state CTA | yes | partial: [compact evidence](437-add-term-compact-evidence.md), native smoke |
| `StylingDialog` | Styles page | yes | partial: per-app styling sections |
| `ToneEditorDialog` | Tones editor | yes | partial: tone confirmations |
| `RetranscribeDialog` | History row actions | yes | partial: retention and cache sections |
| `TranscriptionDetailsDialog` | History details | yes | partial: pending save and reopened editor |
| `FeatureReleaseDialog` | Dashboard feature release | yes | open |
| `PermissionsDialog` | Dashboard permissions | yes | partial: narrow rows and keyboard access |
| `ChangelogDialog` | Root, changelog | yes | partial: short-window action |
| `UpdateDialog` | Root host, update | yes | partial: release notes keyboard scroll |
| `GpuMigrationDialog` | Root host, GPU migration | yes | partial: short-window keyboard scroll |
| `ElevationDeclinedDialog` | Root host, elevation declined | yes | partial: keyboard access to explanation |
| `MenuPopover` | Shared popover and menu builder | yes | shared: keyboard and naming tests, consumers open |
| `ContextMenu` | Re-exports `ContextMenuSurface`; app-wide clipboard menu | no | shared: focus model section, consumers open |
| `ConfirmDialog` | Shared confirmation | yes | shared: nested confirmation sections |
| `ConditionalTooltip` | Shared conditional tooltip | yes | shared: hoverability and source reconciliation |
| `ToolParamsTooltip` | Tool parameter info button | yes | partial: info button target |
| `DialogTitleWithClose` | Shared dialog title | no | shared: runtime reconciliation section |

### Families the starter list did not name

The scan surfaced these families that the issue starter list omits. Each needs
the same per-instance treatment:

- Backup flows: `CreateBackupDialog`, `RestoreBackupDialog`.
- Pairing and invite flows: `PairDeviceDialog`, `ImportInviteDialog`.
- Voice activation: `VoiceActivationDialog`.
- Tones: `ToneDeleteDialog`, `ToneEditDialog`, `ToneManagementMenu`, `ToneSelect`.
- History actions: `TranscriptionOptionsMenu`, `HistoryActionTooltip`,
  `StatusTooltip`.
- Import and transcription: `ImportAudioDialog`, `TranscriptionOptionsMenu`.
- Onboarding tips: `TipToaster`, `TipCard`, `VoiceTypingTipCard`, `BouncyTooltip`.
- Pickers: `GenericModelPicker`, `FreeSoloModelAutocomplete`,
  `MenuPopoverBuilder`.
- Dashboard: `DashboardMenu`.
- Settings selects: 13 `SettingSelect` sites and 19 `Select` sites.

### Root and global dialog hosts

- `root/AppWithLoading.tsx` mounts `ElevationDeclinedDialog`, `ClearLocalDataDialog`
  and `UpdateDialog`. These are global instances, not route-specific dialogs.
- `root/Root.tsx` mounts the app-wide clipboard `ContextMenu` through
  `useContextMenu`.
- `preview/PreviewRoot.tsx` mounts preview-only instances of `Select`, `Tooltip`
  and `ClearLocalDataDialog`. These are fixtures, not product runtime.

### Exclusions and false positives

- `PartyPopper` matches the icon-style candidate pattern and is an icon, not an
  overlay.
- A component declaration and its caller can both appear as sites. For example
  `MenuPopover` declares a `Popover` and its consumers open it. Count sites by
  runtime instance, not by declaration.

### Residual limitations

- This reconciliation does not complete the per-instance interaction matrix. It
  maps ownership and scan coverage; it does not prove the states of each
  instance.
- Native WebView, real audio devices, real pairing, OS display scaling and
  screen-reader output remain unverified here. Those gaps are recorded in the
  individual evidence notes and in
  [merge blockers and next cycle](437-merge-blockers-and-next-cycle.md).
- Line numbers move on every edit and are not stable identifiers.


### Per-instance Chromium before/after audit, 2026-12-26

[437-runtime-instance-audit.md](437-runtime-instance-audit.md) drives 43 audited
triggers in two rounds: 39 overlays and 4 status-only triggers. The core round ran at
head `acc1d607` and base `6f49a2c2`. The expanded round ran at head `273bd0fc` and base
`00bbb61b`. Each instance has dark and light frames,
the accessible name the runtime exposes, an accessibility-tree snapshot, an Escape
result and a focus-return result. Ten overlays also have 150 and 200 percent scaling
measurements. The audit moves these rows from source-level candidates to per-instance
Chromium evidence. The packaged Linux app, its 150 and 200 percent scaling, the
packaged AT-SPI tree and Orca speech are recorded there. Windows and macOS packaged
WebView, physical audio and Orca's focus speech remain unverified.

| Instance | Owner | Added by the audit | Interaction | Still open |
| --- | --- | --- | --- | --- |
| `theme-menu` | `root/ThemeModeToggle.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `profile-dialog` | `settings/ProfileDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `account-delete` | `settings/DeleteAccountDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `account-clear-data` | `settings/ClearLocalDataDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `dictation-microphone` | `settings/MicrophoneDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `dictation-audio` | `settings/AudioDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `dictation-voice` | `settings/VoiceActivationSettingsSection.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `dictation-insertion` | `settings/AppKeybindingsDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `privacy-multidevice` | `settings/MultiDeviceDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `privacy-backup` | `settings/CreateBackupDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `system-diagnostics` | `settings/DiagnosticsDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `system-permissions` | `dashboard/PermissionsDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `ai-transcription` | `settings/AITranscriptionDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `history-options` | `transcriptions/TranscriptionOptionsMenu.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `history-details` | `transcriptions/TranscriptionDetailsDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `dictionary-add` | `dictionary/AddTermDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `dictionary-context` | `dictionary/DictionaryRow.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `styles-more` | `styling/AppStylingRow.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `styles-add` | `styling/ManualAddStyle.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |
| `ai-provider` | `settings/AIPostProcessingDialog.tsx` | dark and light before/after | Escape closes, focus returns | packaged WebView, AT, OS scaling |

### Expanded instance audit, second round

The expanded 22 cover the remaining reachable routes. Three dashboard tips are new at
head. Three status-only triggers open no overlay. Three listboxes gain their
accessible name at head.

| Instance | Owner | Added by the audit | Still open |
| --- | --- | --- | --- |
| `dashboard-tip-apps` | `home/GettingStartedList.tsx` | Dark and light tooltip, new at head, AX tree | packaged WebView, screen reader, audio |
| `dashboard-tip-style` | `home/GettingStartedList.tsx` | Dark and light tooltip, new at head, AX tree | packaged WebView, screen reader, audio |
| `dashboard-tip-dictionary` | `home/GettingStartedList.tsx` | Dark and light tooltip, new at head, AX tree | packaged WebView, screen reader, audio |
| `dashboard-options` | `transcriptions/TranscriptionOptionsMenu.tsx` | Dashboard route to the same Options menu, 2.00 percent dark delta | packaged WebView, screen reader, audio |
| `dashboard-retranscribe` | `transcriptions/RetranscribeDialog.tsx` | Dashboard route to the Retranscribe dialog | packaged WebView, screen reader, audio |
| `dashboard-details` | `transcriptions/TranscriptionDetailsDialog.tsx` | Dashboard route to the details dialog | packaged WebView, screen reader, audio |
| `dictation-language` | `settings/pages/DictationSettingsPage.tsx` | Listbox gains its accessible name at head | packaged WebView, screen reader, audio |
| `dictation-multiple` | `settings/DictationLanguageDialog.tsx` | Multiple languages dialog | packaged WebView, screen reader, audio |
| `ai-postprocessing` | `settings/AIPostProcessingDialog.tsx` | Off row reaches the post-processing dialog | packaged WebView, screen reader, audio |
| `ai-assistant` | `settings/AIAgentModeDialog.tsx` | Assistant mode dialog with two switches | packaged WebView, screen reader, audio |
| `shortcuts-hotkeys` | `settings/ShortcutsDialog.tsx` | Keyboard shortcuts dialog | packaged WebView, screen reader, audio |
| `shortcuts-styles` | `settings/StyleHotkeysDialog.tsx` | Style hotkeys dialog | packaged WebView, screen reader, audio |
| `appearance-pill` | `settings/pages/AppearanceSettingsPage.tsx` | Listbox gains its accessible name at head | packaged WebView, screen reader, audio |
| `appearance-loading` | `settings/pages/AppearanceSettingsPage.tsx` | Listbox gains its accessible name at head | packaged WebView, screen reader, audio |
| `privacy-restore` | `settings/RestoreBackupDialog.tsx` | Restore from a backup dialog | packaged WebView, screen reader, audio |
| `system-check` | `settings/pages/SystemSettingsPage.tsx` | No overlay, update check status in the preview mock | packaged WebView, screen reader, audio |
| `account-signout` | `settings/pages/AccountSettingsPage.tsx` | No overlay, snackbar only | packaged WebView, screen reader, audio |
| `transcriptions-import` | `transcriptions/TranscriptionsPage.tsx` | Import audio dialog | packaged WebView, screen reader, audio |
| `transcriptions-retranscribe` | `transcriptions/RetranscribeDialog.tsx` | History route to the Retranscribe dialog | packaged WebView, screen reader, audio |
| `styling-more-email` | `styling/AppStylingRow.tsx` | Email row menu, 0.64 percent delta | packaged WebView, screen reader, audio |
| `styling-more-notes` | `styling/AppStylingRow.tsx` | Notes row menu, 0.64 percent delta | packaged WebView, screen reader, audio |
| `dictionary-delete` | `dictionary/DictionaryRow.tsx` | No confirm dialog, immediate delete | packaged WebView, screen reader, audio |
