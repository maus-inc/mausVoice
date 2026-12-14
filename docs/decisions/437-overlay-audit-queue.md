# Overlay audit queue: source discovery snapshot

This is a **queue**, not a completed interaction audit. It records textual candidates
from `apps/desktop/src/**/*.tsx` at local head `91b71bd`; it may include imports,
type mentions and shared implementations rather than separate runtime surfaces.
It omits overlays built without these names, other extensions, and conditional
routes hidden behind abstractions. Rediscover and reconcile it with the issue,
shared selects, custom overlays, and actual routes before claiming completeness.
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
| `apps/desktop/src/components/dictionary/AddTermDialog.tsx` | Dialog, ConfirmDialog |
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
| `apps/desktop/src/components/transcriptions/TranscriptionOptionsMenu.tsx` | Tooltip, ContextMenu, MenuPopoverBuilder |
| `apps/desktop/src/components/transcriptions/TranscriptionsPage.tsx` | Dialog |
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
