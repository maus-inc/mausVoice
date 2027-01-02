# Overlay JSX discovery: staged integration snapshot

A mechanical source-discovery aid, not an interaction audit or complete inventory. TypeScript parsed 280 non-test, non-spec, non-story `.tsx` files under `apps/desktop/src`; the selected opening tags produced 108 sites in 70 files. The scan included Dialog, Popover, Popper, Menu, Tooltip, Modal, Snackbar, Drawer, Select, Autocomplete and selected project wrappers (MenuPopover, ContextMenu, ConfirmDialog, ConditionalTooltip, StatusTooltip, ToolParamsTooltip, TipToaster, TipCard, VoiceTypingTipCard, BackupDialogShell, BackupDialogContent). Each row is a source file, not necessarily a distinct runtime surface. Lines refer to staged tree `17d4dd4784c5ff04a177fe91115f0284bc3776bf`; subsequent edits can move them.

This name-based JSX pass misses aliases, namespace-qualified components, components constructed without JSX, custom overlays with other names, inherited/shared select menus and prop-driven instances; it can also count catalogue-only or unreachable components and nested wrappers multiple times. It does not identify the opener, task, states or visual results. Reconcile it with the [audit queue](437-overlay-audit-queue.md), actual routes, dynamic components, other file types, and the [interaction evidence](overlay-interaction-evidence.md) before claiming inventory or individual audit completeness.

| File | Opening tag and line |
| --- | --- |
| `apps/desktop/src/components/common/ConditionalTooltip.tsx` | `Tooltip:17` |
| `apps/desktop/src/components/common/ConfirmDialog.tsx` | `Dialog:127` |
| `apps/desktop/src/components/common/MenuPopover.tsx` | `Popover:154`, `Popover:295`, `MenuPopover:415` |
| `apps/desktop/src/components/common/OverflowTypography.tsx` | `Tooltip:74` |
| `apps/desktop/src/components/common/PromptLeave.tsx` | `Dialog:49` |
| `apps/desktop/src/components/common/Section.tsx` | `Tooltip:77` |
| `apps/desktop/src/components/common/StatusTooltip.tsx` | `Tooltip:16` |
| `apps/desktop/src/components/common/ToolParamsTooltip.tsx` | `Popover:63` |
| `apps/desktop/src/components/common/ToolPermissionPrompt.tsx` | `ToolParamsTooltip:111` |
| `apps/desktop/src/components/common/useContextMenu.tsx` | `ContextMenu:376` |
| `apps/desktop/src/components/dashboard/DashboardPage.tsx` | `TipToaster:50` |
| `apps/desktop/src/components/dashboard/FeatureReleaseDialog.tsx` | `Dialog:379` |
| `apps/desktop/src/components/dashboard/PermissionsDialog.tsx` | `Dialog:318` |
| `apps/desktop/src/components/dictionary/AddTermDialog.tsx` | `ConfirmDialog:443`, `Dialog:502` |
| `apps/desktop/src/components/dictionary/DictionaryRowActions.tsx` | `StatusTooltip:24` |
| `apps/desktop/src/components/home/ActivityHeatmap.tsx` | `Tooltip:498` |
| `apps/desktop/src/components/home/GettingStartedList.tsx` | `Tooltip:61` |
| `apps/desktop/src/components/home/HomeAnalyticsGrid.tsx` | `Tooltip:169` |
| `apps/desktop/src/components/microphone/MicrophoneSelector.tsx` | `Select:166` |
| `apps/desktop/src/components/onboarding/PersonalCredentialsForm.tsx` | `ConfirmDialog:192` |
| `apps/desktop/src/components/onboarding/SignInAccountStep.tsx` | `Dialog:112`, `ConfirmDialog:132` |
| `apps/desktop/src/components/onboarding/TipToaster.tsx` | `VoiceTypingTipCard:210`, `TipCard:215`, `VoiceTypingTipCard:230` |
| `apps/desktop/src/components/root/ChangelogDialog.tsx` | `Dialog:297` |
| `apps/desktop/src/components/root/ElevationDeclinedDialog.tsx` | `Dialog:42` |
| `apps/desktop/src/components/root/GpuMigrationDialog.tsx` | `Dialog:34` |
| `apps/desktop/src/components/root/SenderReceiverChip.tsx` | `Tooltip:35` |
| `apps/desktop/src/components/root/ThemeModeToggle.tsx` | `Menu:123` |
| `apps/desktop/src/components/root/UpdateDialog.tsx` | `Dialog:345` |
| `apps/desktop/src/components/settings/AIAgentModeDialog.tsx` | `Dialog:107`, `Dialog:163` |
| `apps/desktop/src/components/settings/AIPostProcessingDialog.tsx` | `Dialog:30` |
| `apps/desktop/src/components/settings/AITranscriptionConfiguration.tsx` | `Select:856`, `Select:906` |
| `apps/desktop/src/components/settings/AITranscriptionDialog.tsx` | `Dialog:27` |
| `apps/desktop/src/components/settings/ApiKeyList.tsx` | `Autocomplete:792`, `Tooltip:867`, `Dialog:1700` |
| `apps/desktop/src/components/settings/AppKeybindingsDialog.tsx` | `Dialog:80`, `Select:121`, `Select:206`, `Select:423`, `Select:470` |
| `apps/desktop/src/components/settings/AudioDialog.tsx` | `Dialog:70` |
| `apps/desktop/src/components/settings/BackupDialogShell.tsx` | `Dialog:45` |
| `apps/desktop/src/components/settings/ChangePasswordDialog.tsx` | `Dialog:102` |
| `apps/desktop/src/components/settings/ClearLocalDataDialog.tsx` | `BackupDialogShell:405` |
| `apps/desktop/src/components/settings/CreateBackupDialog.tsx` | `BackupDialogContent:555`, `BackupDialogContent:585`, `BackupDialogContent:604`, `BackupDialogShell:760` |
| `apps/desktop/src/components/settings/DeleteAccountDialog.tsx` | `Dialog:174` |
| `apps/desktop/src/components/settings/DiagnosticsDialog.tsx` | `Dialog:210` |
| `apps/desktop/src/components/settings/DictationLanguageDialog.tsx` | `Select:97`, `Dialog:355` |
| `apps/desktop/src/components/settings/FreeSoloModelAutocomplete.tsx` | `Autocomplete:61` |
| `apps/desktop/src/components/settings/MicrophoneDialog.tsx` | `Dialog:232` |
| `apps/desktop/src/components/settings/MultiDeviceDialog.tsx` | `Dialog:341`, `Select:371`, `Select:388`, `Dialog:480`, `Select:1381`, `Dialog:1518` |
| `apps/desktop/src/components/settings/OpenAICompatibleModelPicker.tsx` | `Autocomplete:248` |
| `apps/desktop/src/components/settings/OpenRouterProviderRouting.tsx` | `Select:152` |
| `apps/desktop/src/components/settings/ProfileDialog.tsx` | `Dialog:306`, `ConfirmDialog:390` |
| `apps/desktop/src/components/settings/ProviderFormFields.tsx` | `Tooltip:68` |
| `apps/desktop/src/components/settings/RestoreBackupDialog.tsx` | `BackupDialogContent:489`, `BackupDialogContent:518`, `BackupDialogShell:701` |
| `apps/desktop/src/components/settings/SettingRowControls.tsx` | `Select:65` |
| `apps/desktop/src/components/settings/SettingSummaryRow.tsx` | `ConditionalTooltip:218` |
| `apps/desktop/src/components/settings/ShortcutsDialog.tsx` | `Dialog:181` |
| `apps/desktop/src/components/settings/StyleHotkeysDialog.tsx` | `Dialog:580` |
| `apps/desktop/src/components/settings/UpdateChannelSetting.tsx` | `ConfirmDialog:98` |
| `apps/desktop/src/components/settings/pages/PrivacyDataSettingsPage.tsx` | `ConfirmDialog:253` |
| `apps/desktop/src/components/settings/pages/SystemSettingsPage.tsx` | `ConfirmDialog:273` |
| `apps/desktop/src/components/styling/ManualAddStyle.tsx` | `Tooltip:31`, `Tooltip:118` |
| `apps/desktop/src/components/styling/ManualStylingRow.tsx` | `ConfirmDialog:205`, `StatusTooltip:243` |
| `apps/desktop/src/components/styling/StylingDialog.tsx` | `Dialog:51`, `StatusTooltip:75`, `Tooltip:84` |
| `apps/desktop/src/components/tones/ToneCreateDiscard.tsx` | `ConfirmDialog:17` |
| `apps/desktop/src/components/tones/ToneCreateWizard.tsx` | `Dialog:207` |
| `apps/desktop/src/components/tones/ToneEditConfirmations.tsx` | `ConfirmDialog:22`, `ConfirmDialog:35` |
| `apps/desktop/src/components/tones/ToneEditForm.tsx` | `Dialog:102` |
| `apps/desktop/src/components/tones/ToneSelect.tsx` | `Tooltip:86`, `Tooltip:221`, `Select:307` |
| `apps/desktop/src/components/transcriptions/RetranscribeDialog.tsx` | `Dialog:171`, `Select:188`, `Select:220` |
| `apps/desktop/src/components/transcriptions/TranscriptionDetailsDialog.tsx` | `Dialog:206` |
| `apps/desktop/src/components/transcriptions/TranscriptionOptionsMenu.tsx` | `Tooltip:706` |
| `apps/desktop/src/components/transcriptions/TranscriptionsPage.tsx` | `Dialog:299`, `Select:317`, `Select:353` |
| `apps/desktop/src/preview/PreviewRoot.tsx` | `Select:129`, `Tooltip:165` |
