# Expanded overlay source discovery

This is a reproducible **candidate list**, not a completed inventory or interaction audit.
Run `node apps/desktop/scripts/overlay-discovery.mjs` from the repository root after
installing the workspace dependencies. The command emits JSON; this snapshot records
175 syntactic candidates across 85 files among 776 non-test TypeScript source files in the refreshed local scan.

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
| `apps/desktop/src/components/chats/ConversationListItem.tsx` | `MenuPopoverBuilder:171` (jsx) |
| `apps/desktop/src/components/common/ConditionalTooltip.tsx` | `Tooltip:17` (jsx) |
| `apps/desktop/src/components/common/ConfirmDialog.tsx` | `Dialog:322` (jsx) |
| `apps/desktop/src/components/common/MenuPopover.tsx` | `Popover:302` (jsx), `Popover:302` (jsx), `MenuPopover:452` (jsx), `Popover:157` (jsx) |
| `apps/desktop/src/components/common/OverflowTypography.tsx` | `Tooltip:85` (jsx) |
| `apps/desktop/src/components/common/Section.tsx` | `Tooltip:77` (jsx) |
| `apps/desktop/src/components/common/StatusTooltip.tsx` | `Tooltip:16` (jsx) |
| `apps/desktop/src/components/common/ToolParamsTooltip.tsx` | `Popover:63` (jsx) |
| `apps/desktop/src/components/common/ToolPermissionPrompt.tsx` | `ToolParamsTooltip:111` (jsx) |
| `apps/desktop/src/components/common/useContextMenu.tsx` | `ContextMenu:388` (jsx) |
| `apps/desktop/src/components/dashboard/DashboardPage.tsx` | `FeatureReleaseDialog:48` (jsx), `PermissionsDialog:49` (jsx), `TranscriptionDetailsDialog:50` (jsx), `TipToaster:51` (jsx), `DashboardMenu:66` (jsx) |
| `apps/desktop/src/components/dashboard/FeatureReleaseDialog.tsx` | `Dialog:380` (jsx) |
| `apps/desktop/src/components/dashboard/PermissionsDialog.tsx` | `Dialog:322` (jsx) |
| `apps/desktop/src/components/dictionary/AddTermDialog.tsx` | `ConfirmDialog:495` (jsx), `Dialog:664` (jsx) |
| `apps/desktop/src/components/dictionary/DictionaryPage.tsx` | `AddTermDialog:236` (jsx) |
| `apps/desktop/src/components/dictionary/DictionaryRowActions.tsx` | `StatusTooltip:24` (jsx) |
| `apps/desktop/src/components/home/ActivityHeatmap.tsx` | `Tooltip:656` (jsx), `HeatmapTooltip:735` (jsx) |
| `apps/desktop/src/components/home/GettingStartedList.tsx` | `Tooltip:62` (jsx) |
| `apps/desktop/src/components/home/HomeAnalyticsGrid.tsx` | `Tooltip:165` (jsx) |
| `apps/desktop/src/components/microphone/MicrophoneSelector.tsx` | `Select:203` (jsx) |
| `apps/desktop/src/components/onboarding/PersonalCredentialsForm.tsx` | `ConfirmDialog:192` (jsx) |
| `apps/desktop/src/components/onboarding/SignInAccountStep.tsx` | `Dialog:112` (jsx), `ConfirmDialog:132` (jsx) |
| `apps/desktop/src/components/onboarding/TipToaster.tsx` | `VoiceTypingTipCard:308` (jsx), `TipCard:223` (jsx), `VoiceTypingTipCard:308` (jsx), `VoiceTypingTipCard:207` (jsx) |
| `apps/desktop/src/components/onboarding/TutorialForm.tsx` | `BouncyTooltip:220` (jsx), `BouncyTooltip:220` (jsx), `BouncyTooltip:206` (jsx) |
| `apps/desktop/src/components/root/AppWithLoading.tsx` | `ElevationDeclinedDialog:148` (jsx), `ClearLocalDataDialog:151` (jsx), `UpdateDialog:156` (jsx) |
| `apps/desktop/src/components/root/ChangelogDialog.tsx` | `Dialog:299` (jsx) |
| `apps/desktop/src/components/root/ElevationDeclinedDialog.tsx` | `Dialog:43` (jsx) |
| `apps/desktop/src/components/root/GpuMigrationDialog.tsx` | `Dialog:35` (jsx) |
| `apps/desktop/src/components/root/Header.tsx` | `GpuMigrationDialog:179` (jsx) |
| `apps/desktop/src/components/root/RootDialogs.tsx` | `RetranscribeDialog:23` (jsx), `ToneEditorDialog:24` (jsx), `AITranscriptionDialog:25` (jsx), `AIPostProcessingDialog:26` (jsx), `AIAgentModeDialog:27` (jsx), `ProfileDialog:28` (jsx), `MicrophoneDialog:29` (jsx), `AudioDialog:30` (jsx), `ShortcutsDialog:31` (jsx), `CreateBackupDialog:32` (jsx), `RestoreBackupDialog:33` (jsx), `DeleteAccountDialog:34` (jsx), `ChangePasswordDialog:35` (jsx), `MultiDeviceDialog:36` (jsx), `DictationLanguageDialog:37` (jsx), `StyleHotkeysDialog:38` (jsx), `AppKeybindingsDialog:39` (jsx), `DiagnosticsDialog:40` (jsx) |
| `apps/desktop/src/components/root/SenderReceiverChip.tsx` | `Tooltip:35` (jsx) |
| `apps/desktop/src/components/root/ThemeModeToggle.tsx` | `Menu:227` (jsx) |
| `apps/desktop/src/components/root/TitleBar.tsx` | `Tooltip:532` (jsx) |
| `apps/desktop/src/components/root/UpdateDialog.tsx` | `Dialog:347` (jsx), `ChangelogDialog:475` (jsx) |
| `apps/desktop/src/components/settings/AIAgentModeDialog.tsx` | `Dialog:288` (jsx), `Dialog:288` (jsx), `Dialog:139` (jsx) |
| `apps/desktop/src/components/settings/AIPostProcessingDialog.tsx` | `Dialog:134` (jsx) |
| `apps/desktop/src/components/settings/AITranscriptionConfiguration.tsx` | `Select:907` (jsx), `Select:907` (jsx), `Select:857` (jsx) |
| `apps/desktop/src/components/settings/AITranscriptionDialog.tsx` | `Dialog:29` (jsx) |
| `apps/desktop/src/components/settings/ApiKeyList.tsx` | `OpenAICompatibleModelPicker:1182` (jsx), `OpenRouterModelPicker:1214` (jsx), `OllamaModelPicker:1228` (jsx), `GenericModelPicker:1248` (jsx), `Autocomplete:1324` (jsx), `Tooltip:1405` (jsx), `Dialog:2346` (jsx) |
| `apps/desktop/src/components/settings/AppKeybindingsDialog.tsx` | `Dialog:121` (jsx), `Select:473` (jsx), `Select:473` (jsx), `Select:473` (jsx), `Select:473` (jsx), `Select:144` (jsx), `Select:208` (jsx), `Select:430` (jsx) |
| `apps/desktop/src/components/settings/AudioDialog.tsx` | `Dialog:74` (jsx) |
| `apps/desktop/src/components/settings/BackupDialogShell.tsx` | `Dialog:49` (jsx) |
| `apps/desktop/src/components/settings/ChangePasswordDialog.tsx` | `Dialog:110` (jsx) |
| `apps/desktop/src/components/settings/DeleteAccountDialog.tsx` | `Dialog:276` (jsx) |
| `apps/desktop/src/components/settings/DiagnosticsDialog.tsx` | `Dialog:220` (jsx) |
| `apps/desktop/src/components/settings/DictationLanguageDialog.tsx` | `Select:102` (jsx), `Dialog:358` (jsx) |
| `apps/desktop/src/components/settings/FreeSoloModelAutocomplete.tsx` | `Autocomplete:63` (jsx) |
| `apps/desktop/src/components/settings/LocalStyleProfilesSettings.tsx` | `SettingSelect:1043` (jsx), `SettingSelect:1043` (jsx), `SettingSelect:1043` (jsx), `SettingSelect:1043` (jsx), `SettingSelect:1043` (jsx), `SettingSelect:1043` (jsx), `SettingSelect:1043` (jsx), `SettingSelect:1043` (jsx), `SettingSelect:1043` (jsx), `ConfirmDialog:1954` (jsx), `SettingSelect:453` (jsx), `SettingSelect:486` (jsx), `SettingSelect:665` (jsx), `SettingSelect:871` (jsx), `SettingSelect:900` (jsx), `SettingSelect:942` (jsx), `SettingSelect:977` (jsx), `SettingSelect:1011` (jsx) |
| `apps/desktop/src/components/settings/MicrophoneDialog.tsx` | `Dialog:402` (jsx) |
| `apps/desktop/src/components/settings/MultiDeviceDialog.tsx` | `Dialog:1536` (jsx), `Select:1393` (jsx), `Select:1393` (jsx), `Dialog:1536` (jsx), `Select:1393` (jsx), `Dialog:1536` (jsx), `PairDeviceDialog:1583` (jsx), `ImportInviteDialog:1597` (jsx), `Dialog:343` (jsx), `Select:373` (jsx), `Select:394` (jsx), `Dialog:492` (jsx) |
| `apps/desktop/src/components/settings/OllamaModelPicker.tsx` | `FreeSoloModelAutocomplete:157` (jsx) |
| `apps/desktop/src/components/settings/OpenAICompatibleModelPicker.tsx` | `FreeSoloModelAutocomplete:249` (jsx) |
| `apps/desktop/src/components/settings/OpenRouterProviderRouting.tsx` | `Select:153` (jsx) |
| `apps/desktop/src/components/settings/PillLoadingIndicatorSetting.tsx` | `SettingSelect:137` (jsx) |
| `apps/desktop/src/components/settings/PillLocateModifierSetting.tsx` | `SettingSelect:95` (jsx) |
| `apps/desktop/src/components/settings/ProfileDialog.tsx` | `Dialog:310` (jsx), `ConfirmDialog:439` (jsx) |
| `apps/desktop/src/components/settings/ProviderFormFields.tsx` | `Tooltip:153` (jsx) |
| `apps/desktop/src/components/settings/SettingRowControls.tsx` | `Select:66` (jsx) |
| `apps/desktop/src/components/settings/SettingSummaryRow.tsx` | `ConditionalTooltip:218` (jsx) |
| `apps/desktop/src/components/settings/ShortcutsDialog.tsx` | `Dialog:181` (jsx) |
| `apps/desktop/src/components/settings/StyleHotkeysDialog.tsx` | `Dialog:580` (jsx) |
| `apps/desktop/src/components/settings/UpdateChannelSetting.tsx` | `ConfirmDialog:177` (jsx) |
| `apps/desktop/src/components/settings/VoiceActivationSettingsSection.tsx` | `ConfirmDialog:1661` (jsx), `SettingSelect:2027` (jsx), `Dialog:2227` (jsx), `VoiceActivationDialog:2478` (jsx) |
| `apps/desktop/src/components/settings/pages/AppearanceSettingsPage.tsx` | `PartyPopper:205` (jsx) |
| `apps/desktop/src/components/settings/pages/DictationSettingsPage.tsx` | `SettingSelect:323` (jsx) |
| `apps/desktop/src/components/settings/pages/PrivacyDataSettingsPage.tsx` | `ConfirmDialog:253` (jsx) |
| `apps/desktop/src/components/settings/pages/SystemSettingsPage.tsx` | `ConfirmDialog:273` (jsx) |
| `apps/desktop/src/components/styling/AppStylingLayout.tsx` | `ToneSelect:159` (jsx) |
| `apps/desktop/src/components/styling/AppStylingRow.tsx` | `ToneSelect:154` (jsx), `MenuPopoverBuilder:174` (jsx) |
| `apps/desktop/src/components/styling/ManualAddStyle.tsx` | `MenuPopoverBuilder:192` (jsx) |
| `apps/desktop/src/components/styling/ManualStylingRow.tsx` | `ConfirmDialog:220` (jsx), `StatusTooltip:259` (jsx), `MenuPopoverBuilder:267` (jsx), `ToneDeleteDialog:429` (jsx) |
| `apps/desktop/src/components/styling/StylingDialog.tsx` | `Dialog:52` (jsx), `StatusTooltip:76` (jsx), `Tooltip:85` (jsx) |
| `apps/desktop/src/components/styling/StylingPage.tsx` | `StylingDialog:25` (jsx) |
| `apps/desktop/src/components/tones/ToneCreateDiscard.tsx` | `ConfirmDialog:17` (jsx) |
| `apps/desktop/src/components/tones/ToneCreateWizard.tsx` | `Dialog:207` (jsx) |
| `apps/desktop/src/components/tones/ToneEditConfirmations.tsx` | `ConfirmDialog:36` (jsx), `ConfirmDialog:36` (jsx), `ConfirmDialog:22` (jsx) |
| `apps/desktop/src/components/tones/ToneEditForm.tsx` | `Dialog:103` (jsx) |
| `apps/desktop/src/components/tones/ToneEditorDialog.tsx` | `ToneEditDialog:30` (jsx) |
| `apps/desktop/src/components/tones/ToneSelect.tsx` | `MenuPopoverBuilder:198` (jsx), `Tooltip:204` (jsx), `Select:289` (jsx), `ToneManagementMenu:318` (jsx) |
| `apps/desktop/src/components/transcriptions/RetranscribeDialog.tsx` | `Dialog:171` (jsx), `Select:220` (jsx), `Select:220` (jsx), `Select:188` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptRow.tsx` | `TranscriptionOptionsMenu:284` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptionDetailsDialog.tsx` | `Dialog:206` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptionOptionsMenu.tsx` | `Tooltip:707` (jsx), `HistoryActionTooltip:858` (jsx), `HistoryActionTooltip:858` (jsx), `MenuPopoverBuilder:850` (jsx), `HistoryActionTooltip:858` (jsx), `HistoryActionTooltip:767` (jsx), `HistoryActionTooltip:816` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptionsPage.tsx` | `Dialog:295` (jsx), `Select:388` (jsx), `Select:388` (jsx), `ImportAudioDialog:518` (jsx), `Select:352` (jsx) |
| `apps/desktop/src/preview/PreviewRoot.tsx` | `Select:140` (jsx), `Tooltip:179` (jsx), `ChangelogDialog:223` (jsx), `GpuMigrationDialog:228` (jsx), `ClearLocalDataDialog:245` (jsx), `ElevationDeclinedDialog:246` (jsx), `UpdateDialog:247` (jsx) |

## Snapshot scope and status

This refreshed snapshot was generated with `node apps/desktop/scripts/overlay-discovery.mjs` after merging base `506f8aa5f`, which added the native caption overlay, and adding the `viewport` token module: **175 syntactic candidates across 85 files** in **770 non-test TypeScript source files**. The new candidate is the maximize cell's tooltip in `TitleBar.tsx`, which the caption overlay drives from a native hover event. The generated line references reflect the merged source tree. This is still only candidate discovery. The rows have not each been reconciled to runtime instances, routes, states, keyboard/pointer behavior, themes, locales or native WebView behavior. The separate queue and interaction notes remain partial, not a declaration that any row is closed. The `ActivityHeatmap` tooltip candidate is removed because the overlapping popup was replaced by an inline persistent detail surface. Regenerate this snapshot after any later production-source changes; line numbers and false-positive candidates are not stable IDs.
