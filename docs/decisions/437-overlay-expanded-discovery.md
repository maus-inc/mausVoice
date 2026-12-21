# Expanded overlay source discovery

This is a reproducible **candidate list**, not a completed inventory or interaction audit.
Run `node apps/desktop/scripts/overlay-discovery.mjs` from the repository root after
installing the workspace dependencies. The command emits JSON; this snapshot records
160 syntactic sites in 83 files among 710 non-test TypeScript source files.

The scan recognizes selected component-name suffixes, named import aliases, MUI
namespace imports, React createElement calls and literal dialog roles. It deliberately
includes wrapper usages, preview-only sites and false positives: for example,
`PartyPopper` is an icon, not an overlay. A declaration and its caller can appear
as separate sites. It does not resolve local default-import aliases or follow
re-exports, infer runtime values or spread attributes, identify dynamically rendered components, classify roles in arbitrary
objects such as MUI slot props, or prove a route can be reached. Some custom overlays
have names outside its candidate pattern. Reconcile each candidate with real usage,
the existing audit queue and interaction evidence; missing or listed sites are not
proof of completeness. Line numbers are a snapshot and will move.

The earlier JSX-only scan remains at `437-overlay-jsx-discovery.md` as historical
context. The expanded scan surfaces, among other things, the onboarding
`BouncyTooltip` call sites, root dialog mounting sites, model-picker usages and
the import-audio dialog wrapper. Each still needs individual triage; a discovered
call site is not an inspected surface.

| File | Candidate sites (component:line, kind) |
| --- | --- |
| `apps/desktop/src/components/chats/ConversationListItem.tsx` | `MenuPopoverBuilder:168` (jsx) |
| `apps/desktop/src/components/common/ConditionalTooltip.tsx` | `Tooltip:17` (jsx) |
| `apps/desktop/src/components/common/ConfirmDialog.tsx` | `Dialog:127` (jsx) |
| `apps/desktop/src/components/common/MenuPopover.tsx` | `Popover:154` (jsx), `Popover:298` (jsx), `MenuPopover:441` (jsx) |
| `apps/desktop/src/components/common/OverflowTypography.tsx` | `Tooltip:74` (jsx) |
| `apps/desktop/src/components/common/PromptLeave.tsx` | `Dialog:49` (jsx) |
| `apps/desktop/src/components/common/Section.tsx` | `Tooltip:77` (jsx) |
| `apps/desktop/src/components/common/StatusTooltip.tsx` | `Tooltip:16` (jsx) |
| `apps/desktop/src/components/common/ToolParamsTooltip.tsx` | `Popover:63` (jsx) |
| `apps/desktop/src/components/common/ToolPermissionPrompt.tsx` | `ToolParamsTooltip:111` (jsx) |
| `apps/desktop/src/components/common/useContextMenu.tsx` | `ContextMenu:376` (jsx) |
| `apps/desktop/src/components/dashboard/DashboardPage.tsx` | `FeatureReleaseDialog:47` (jsx), `PermissionsDialog:48` (jsx), `TranscriptionDetailsDialog:49` (jsx), `TipToaster:50` (jsx), `DashboardMenu:65` (jsx) |
| `apps/desktop/src/components/dashboard/FeatureReleaseDialog.tsx` | `Dialog:379` (jsx) |
| `apps/desktop/src/components/dashboard/PermissionsDialog.tsx` | `Dialog:318` (jsx) |
| `apps/desktop/src/components/dictionary/AddTermDialog.tsx` | `ConfirmDialog:443` (jsx), `Dialog:502` (jsx) |
| `apps/desktop/src/components/dictionary/DictionaryPage.tsx` | `AddTermDialog:229` (jsx) |
| `apps/desktop/src/components/dictionary/DictionaryRowActions.tsx` | `StatusTooltip:24` (jsx) |
| `apps/desktop/src/components/home/ActivityHeatmap.tsx` | `Tooltip:498` (jsx) |
| `apps/desktop/src/components/home/GettingStartedList.tsx` | `Tooltip:61` (jsx) |
| `apps/desktop/src/components/home/HomeAnalyticsGrid.tsx` | `Tooltip:169` (jsx) |
| `apps/desktop/src/components/microphone/MicrophoneSelector.tsx` | `Select:203` (jsx) |
| `apps/desktop/src/components/onboarding/PersonalCredentialsForm.tsx` | `ConfirmDialog:192` (jsx) |
| `apps/desktop/src/components/onboarding/SignInAccountStep.tsx` | `Dialog:112` (jsx), `ConfirmDialog:132` (jsx) |
| `apps/desktop/src/components/onboarding/TipToaster.tsx` | `VoiceTypingTipCard:207` (jsx), `TipCard:223` (jsx), `VoiceTypingTipCard:308` (jsx) |
| `apps/desktop/src/components/onboarding/TutorialForm.tsx` | `BouncyTooltip:206` (jsx), `BouncyTooltip:220` (jsx) |
| `apps/desktop/src/components/root/AppWithLoading.tsx` | `ElevationDeclinedDialog:148` (jsx), `ClearLocalDataDialog:151` (jsx), `UpdateDialog:156` (jsx) |
| `apps/desktop/src/components/root/ChangelogDialog.tsx` | `Dialog:297` (jsx) |
| `apps/desktop/src/components/root/ElevationDeclinedDialog.tsx` | `Dialog:42` (jsx) |
| `apps/desktop/src/components/root/GpuMigrationDialog.tsx` | `Dialog:34` (jsx) |
| `apps/desktop/src/components/root/Header.tsx` | `MenuPopoverBuilder:122` (jsx), `GpuMigrationDialog:195` (jsx) |
| `apps/desktop/src/components/root/RootDialogs.tsx` | `RetranscribeDialog:23` (jsx), `ToneEditorDialog:24` (jsx), `AITranscriptionDialog:25` (jsx), `AIPostProcessingDialog:26` (jsx), `AIAgentModeDialog:27` (jsx), `ProfileDialog:28` (jsx), `MicrophoneDialog:29` (jsx), `AudioDialog:30` (jsx), `ShortcutsDialog:31` (jsx), `CreateBackupDialog:32` (jsx), `RestoreBackupDialog:33` (jsx), `DeleteAccountDialog:34` (jsx), `ChangePasswordDialog:35` (jsx), `MultiDeviceDialog:36` (jsx), `DictationLanguageDialog:37` (jsx), `StyleHotkeysDialog:38` (jsx), `AppKeybindingsDialog:39` (jsx), `DiagnosticsDialog:40` (jsx) |
| `apps/desktop/src/components/root/SenderReceiverChip.tsx` | `Tooltip:35` (jsx) |
| `apps/desktop/src/components/root/ThemeModeToggle.tsx` | `Menu:123` (jsx) |
| `apps/desktop/src/components/root/UpdateDialog.tsx` | `Dialog:345` (jsx), `ChangelogDialog:473` (jsx) |
| `apps/desktop/src/components/settings/AIAgentModeDialog.tsx` | `Dialog:107` (jsx), `Dialog:163` (jsx) |
| `apps/desktop/src/components/settings/AIPostProcessingDialog.tsx` | `Dialog:30` (jsx) |
| `apps/desktop/src/components/settings/AITranscriptionConfiguration.tsx` | `Select:856` (jsx), `Select:906` (jsx) |
| `apps/desktop/src/components/settings/AITranscriptionDialog.tsx` | `Dialog:27` (jsx) |
| `apps/desktop/src/components/settings/ApiKeyList.tsx` | `OpenRouterModelPicker:672` (jsx), `OllamaModelPicker:686` (jsx), `OpenAICompatibleModelPicker:703` (jsx), `GenericModelPicker:717` (jsx), `Autocomplete:792` (jsx), `Tooltip:869` (jsx), `Dialog:1702` (jsx) |
| `apps/desktop/src/components/settings/AppKeybindingsDialog.tsx` | `Dialog:80` (jsx), `Select:121` (jsx), `Select:206` (jsx), `Select:423` (jsx), `Select:470` (jsx) |
| `apps/desktop/src/components/settings/AudioDialog.tsx` | `Dialog:70` (jsx) |
| `apps/desktop/src/components/settings/BackupDialogShell.tsx` | `Dialog:45` (jsx) |
| `apps/desktop/src/components/settings/ChangePasswordDialog.tsx` | `Dialog:102` (jsx) |
| `apps/desktop/src/components/settings/DeleteAccountDialog.tsx` | `Dialog:275` (jsx) |
| `apps/desktop/src/components/settings/DiagnosticsDialog.tsx` | `Dialog:210` (jsx) |
| `apps/desktop/src/components/settings/DictationLanguageDialog.tsx` | `Select:97` (jsx), `Dialog:355` (jsx) |
| `apps/desktop/src/components/settings/FreeSoloModelAutocomplete.tsx` | `Autocomplete:61` (jsx) |
| `apps/desktop/src/components/settings/MicrophoneDialog.tsx` | `Dialog:398` (jsx) |
| `apps/desktop/src/components/settings/MultiDeviceDialog.tsx` | `Dialog:341` (jsx), `Select:371` (jsx), `Select:388` (jsx), `Dialog:480` (jsx), `Select:1381` (jsx), `Dialog:1518` (jsx), `PairDeviceDialog:1565` (jsx), `ImportInviteDialog:1579` (jsx) |
| `apps/desktop/src/components/settings/OllamaModelPicker.tsx` | `FreeSoloModelAutocomplete:157` (jsx) |
| `apps/desktop/src/components/settings/OpenAICompatibleModelPicker.tsx` | `Autocomplete:249` (jsx) |
| `apps/desktop/src/components/settings/OpenRouterProviderRouting.tsx` | `Select:152` (jsx) |
| `apps/desktop/src/components/settings/PillLoadingIndicatorSetting.tsx` | `SettingSelect:137` (jsx) |
| `apps/desktop/src/components/settings/PillLocateModifierSetting.tsx` | `SettingSelect:95` (jsx) |
| `apps/desktop/src/components/settings/ProfileDialog.tsx` | `Dialog:306` (jsx), `ConfirmDialog:390` (jsx) |
| `apps/desktop/src/components/settings/ProviderFormFields.tsx` | `Tooltip:68` (jsx) |
| `apps/desktop/src/components/settings/SettingRowControls.tsx` | `Select:65` (jsx) |
| `apps/desktop/src/components/settings/SettingSummaryRow.tsx` | `ConditionalTooltip:218` (jsx) |
| `apps/desktop/src/components/settings/ShortcutsDialog.tsx` | `Dialog:181` (jsx) |
| `apps/desktop/src/components/settings/StyleHotkeysDialog.tsx` | `Dialog:580` (jsx) |
| `apps/desktop/src/components/settings/UpdateChannelSetting.tsx` | `ConfirmDialog:98` (jsx) |
| `apps/desktop/src/components/settings/pages/AppearanceSettingsPage.tsx` | `PartyPopper:205` (jsx) |
| `apps/desktop/src/components/settings/pages/DictationSettingsPage.tsx` | `SettingSelect:320` (jsx) |
| `apps/desktop/src/components/settings/pages/PrivacyDataSettingsPage.tsx` | `ConfirmDialog:253` (jsx) |
| `apps/desktop/src/components/settings/pages/SystemSettingsPage.tsx` | `ConfirmDialog:273` (jsx) |
| `apps/desktop/src/components/styling/AppStylingLayout.tsx` | `ToneSelect:158` (jsx) |
| `apps/desktop/src/components/styling/AppStylingRow.tsx` | `ToneSelect:154` (jsx), `MenuPopoverBuilder:174` (jsx) |
| `apps/desktop/src/components/styling/ManualAddStyle.tsx` | `Tooltip:31` (jsx), `Tooltip:119` (jsx), `MenuPopoverBuilder:156` (jsx) |
| `apps/desktop/src/components/styling/ManualStylingRow.tsx` | `ConfirmDialog:205` (jsx), `StatusTooltip:243` (jsx), `MenuPopoverBuilder:251` (jsx), `ToneDeleteDialog:386` (jsx) |
| `apps/desktop/src/components/styling/StylingDialog.tsx` | `Dialog:51` (jsx), `StatusTooltip:75` (jsx), `Tooltip:84` (jsx) |
| `apps/desktop/src/components/styling/StylingPage.tsx` | `StylingDialog:25` (jsx) |
| `apps/desktop/src/components/tones/ToneCreateDiscard.tsx` | `ConfirmDialog:17` (jsx) |
| `apps/desktop/src/components/tones/ToneCreateWizard.tsx` | `Dialog:207` (jsx) |
| `apps/desktop/src/components/tones/ToneEditConfirmations.tsx` | `ConfirmDialog:22` (jsx), `ConfirmDialog:35` (jsx) |
| `apps/desktop/src/components/tones/ToneEditForm.tsx` | `Dialog:102` (jsx) |
| `apps/desktop/src/components/tones/ToneEditorDialog.tsx` | `ToneEditDialog:30` (jsx) |
| `apps/desktop/src/components/tones/ToneSelect.tsx` | `Tooltip:86` (jsx), `MenuPopoverBuilder:215` (jsx), `Tooltip:221` (jsx), `Select:307` (jsx), `ToneEditMenu:339` (jsx) |
| `apps/desktop/src/components/transcriptions/RetranscribeDialog.tsx` | `Dialog:171` (jsx), `Select:188` (jsx), `Select:220` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptRow.tsx` | `TranscriptionOptionsMenu:258` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptionDetailsDialog.tsx` | `Dialog:206` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptionOptionsMenu.tsx` | `Tooltip:706` (jsx), `HistoryActionTooltip:766` (jsx), `HistoryActionTooltip:815` (jsx), `MenuPopoverBuilder:849` (jsx), `HistoryActionTooltip:856` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptionsPage.tsx` | `Dialog:299` (jsx), `Select:317` (jsx), `Select:353` (jsx), `ImportAudioDialog:486` (jsx) |
| `apps/desktop/src/preview/PreviewRoot.tsx` | `Select:129` (jsx), `Tooltip:165` (jsx), `ClearLocalDataDialog:199` (jsx) |

## Newer base requires rediscovery

The checked-out merge is based on `07faa740`; the upstream base reference observed
at the time of this scan was `b1aab558`, which has not been integrated. A
read-only scan of 60 changed production TypeScript files from that base found
candidates in seven files. In particular, the newly added
`LocalStyleProfilesSettings.tsx` contains nine `SettingSelect` sites and a
profile-deletion `ConfirmDialog`; the changed `AIPostProcessingDialog.tsx`
contains a dialog, and the changed styling/tone files also contain overlay
sites. These observations are only a subset of the newer base, not a full scan
of the merged application or any inspection. Integrate the base normally,
regenerate the candidate snapshot, reconcile the new and changed surfaces, and
inspect their actual states before treating the audit as complete.
