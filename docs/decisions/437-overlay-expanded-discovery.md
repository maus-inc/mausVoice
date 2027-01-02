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
| `apps/desktop/src/components/common/MenuPopover.tsx` | `Popover:157` (jsx), `Popover:302` (jsx), `MenuPopover:452` (jsx) |
| `apps/desktop/src/components/common/OverflowTypography.tsx` | `Tooltip:85` (jsx) |
| `apps/desktop/src/components/common/Section.tsx` | `Tooltip:77` (jsx) |
| `apps/desktop/src/components/common/StatusTooltip.tsx` | `Tooltip:16` (jsx) |
| `apps/desktop/src/components/common/ToolParamsTooltip.tsx` | `Popover:63` (jsx) |
| `apps/desktop/src/components/common/ToolPermissionPrompt.tsx` | `ToolParamsTooltip:111` (jsx) |
| `apps/desktop/src/components/common/useContextMenu.tsx` | `ContextMenu:383` (jsx) |
| `apps/desktop/src/components/dashboard/DashboardPage.tsx` | `FeatureReleaseDialog:48` (jsx), `PermissionsDialog:49` (jsx), `TranscriptionDetailsDialog:50` (jsx), `TipToaster:51` (jsx), `DashboardMenu:66` (jsx) |
| `apps/desktop/src/components/dashboard/FeatureReleaseDialog.tsx` | `Dialog:381` (jsx) |
| `apps/desktop/src/components/dashboard/PermissionsDialog.tsx` | `Dialog:322` (jsx) |
| `apps/desktop/src/components/dictionary/AddTermDialog.tsx` | `ConfirmDialog:495` (jsx), `Dialog:664` (jsx) |
| `apps/desktop/src/components/dictionary/DictionaryPage.tsx` | `AddTermDialog:236` (jsx) |
| `apps/desktop/src/components/dictionary/DictionaryRowActions.tsx` | `StatusTooltip:24` (jsx) |
| `apps/desktop/src/components/home/ActivityHeatmap.tsx` | `Tooltip:656` (jsx), `HeatmapTooltip:735` (jsx) |
| `apps/desktop/src/components/home/GettingStartedList.tsx` | `Tooltip:62` (jsx) |
| `apps/desktop/src/components/home/HomeAnalyticsGrid.tsx` | `Tooltip:165` (jsx) |
| `apps/desktop/src/components/microphone/MicrophoneSelector.tsx` | `Select:209` (jsx) |
| `apps/desktop/src/components/onboarding/PersonalCredentialsForm.tsx` | `ConfirmDialog:192` (jsx) |
| `apps/desktop/src/components/onboarding/SignInAccountStep.tsx` | `Dialog:112` (jsx), `ConfirmDialog:132` (jsx) |
| `apps/desktop/src/components/onboarding/TipToaster.tsx` | `VoiceTypingTipCard:213` (jsx), `TipCard:229` (jsx), `VoiceTypingTipCard:337` (jsx) |
| `apps/desktop/src/components/onboarding/TutorialForm.tsx` | `BouncyTooltip:206` (jsx), `BouncyTooltip:220` (jsx) |
| `apps/desktop/src/components/root/AppWithLoading.tsx` | `ElevationDeclinedDialog:148` (jsx), `ClearLocalDataDialog:151` (jsx), `UpdateDialog:156` (jsx) |
| `apps/desktop/src/components/root/ChangelogDialog.tsx` | `Dialog:299` (jsx) |
| `apps/desktop/src/components/root/ElevationDeclinedDialog.tsx` | `Dialog:45` (jsx) |
| `apps/desktop/src/components/root/GpuMigrationDialog.tsx` | `Dialog:37` (jsx) |
| `apps/desktop/src/components/root/Header.tsx` | `GpuMigrationDialog:179` (jsx) |
| `apps/desktop/src/components/root/RootDialogs.tsx` | `RetranscribeDialog:23` (jsx), `ToneEditorDialog:24` (jsx), `AITranscriptionDialog:25` (jsx), `AIPostProcessingDialog:26` (jsx), `AIAgentModeDialog:27` (jsx), `ProfileDialog:28` (jsx), `MicrophoneDialog:29` (jsx), `AudioDialog:30` (jsx), `ShortcutsDialog:31` (jsx), `CreateBackupDialog:32` (jsx), `RestoreBackupDialog:33` (jsx), `DeleteAccountDialog:34` (jsx), `ChangePasswordDialog:35` (jsx), `MultiDeviceDialog:36` (jsx), `DictationLanguageDialog:37` (jsx), `StyleHotkeysDialog:38` (jsx), `AppKeybindingsDialog:39` (jsx), `DiagnosticsDialog:40` (jsx) |
| `apps/desktop/src/components/root/SenderReceiverChip.tsx` | `Tooltip:35` (jsx) |
| `apps/desktop/src/components/root/ThemeModeToggle.tsx` | `Menu:227` (jsx) |
| `apps/desktop/src/components/root/TitleBar.tsx` | `Tooltip:532` (jsx) |
| `apps/desktop/src/components/root/UpdateDialog.tsx` | `Dialog:349` (jsx), `ChangelogDialog:469` (jsx) |
| `apps/desktop/src/components/settings/AIAgentModeDialog.tsx` | `Dialog:139` (jsx), `Dialog:288` (jsx) |
| `apps/desktop/src/components/settings/AIPostProcessingDialog.tsx` | `Dialog:134` (jsx) |
| `apps/desktop/src/components/settings/AITranscriptionConfiguration.tsx` | `Select:860` (jsx), `Select:914` (jsx) |
| `apps/desktop/src/components/settings/AITranscriptionDialog.tsx` | `Dialog:29` (jsx) |
| `apps/desktop/src/components/settings/ApiKeyList.tsx` | `OpenAICompatibleModelPicker:1204` (jsx), `OpenRouterModelPicker:1236` (jsx), `OllamaModelPicker:1250` (jsx), `GenericModelPicker:1270` (jsx), `Autocomplete:1346` (jsx), `Tooltip:1427` (jsx), `Dialog:2346` (jsx) |
| `apps/desktop/src/components/settings/AppKeybindingsDialog.tsx` | `Dialog:121` (jsx), `Select:144` (jsx), `Select:208` (jsx), `Select:430` (jsx), `Select:473` (jsx) |
| `apps/desktop/src/components/settings/AudioDialog.tsx` | `Dialog:74` (jsx) |
| `apps/desktop/src/components/settings/BackupDialogShell.tsx` | `Dialog:49` (jsx) |
| `apps/desktop/src/components/settings/ChangePasswordDialog.tsx` | `Dialog:110` (jsx) |
| `apps/desktop/src/components/settings/DeleteAccountDialog.tsx` | `Dialog:276` (jsx) |
| `apps/desktop/src/components/settings/DiagnosticsDialog.tsx` | `Dialog:220` (jsx) |
| `apps/desktop/src/components/settings/DictationLanguageDialog.tsx` | `Select:102` (jsx), `Dialog:358` (jsx) |
| `apps/desktop/src/components/settings/FreeSoloModelAutocomplete.tsx` | `Autocomplete:63` (jsx) |
| `apps/desktop/src/components/settings/LocalStyleProfilesSettings.tsx` | `SettingSelect:454` (jsx), `SettingSelect:487` (jsx), `SettingSelect:666` (jsx), `SettingSelect:872` (jsx), `SettingSelect:901` (jsx), `SettingSelect:943` (jsx), `SettingSelect:978` (jsx), `SettingSelect:1012` (jsx), `SettingSelect:1044` (jsx), `ConfirmDialog:1969` (jsx) |
| `apps/desktop/src/components/settings/MicrophoneDialog.tsx` | `Dialog:402` (jsx) |
| `apps/desktop/src/components/settings/MultiDeviceDialog.tsx` | `Dialog:343` (jsx), `Select:373` (jsx), `Select:394` (jsx), `Dialog:492` (jsx), `Select:1416` (jsx), `Dialog:1559` (jsx), `PairDeviceDialog:1606` (jsx), `ImportInviteDialog:1620` (jsx) |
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
| `apps/desktop/src/components/settings/StyleHotkeysDialog.tsx` | `Dialog:584` (jsx) |
| `apps/desktop/src/components/settings/UpdateChannelSetting.tsx` | `ConfirmDialog:177` (jsx) |
| `apps/desktop/src/components/settings/VoiceActivationSettingsSection.tsx` | `ConfirmDialog:2060` (jsx), `SettingSelect:2452` (jsx), `Dialog:2652` (jsx), `VoiceActivationDialog:2903` (jsx) |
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
| `apps/desktop/src/components/tones/ToneEditConfirmations.tsx` | `ConfirmDialog:22` (jsx), `ConfirmDialog:36` (jsx) |
| `apps/desktop/src/components/tones/ToneEditForm.tsx` | `Dialog:103` (jsx) |
| `apps/desktop/src/components/tones/ToneEditorDialog.tsx` | `ToneEditDialog:30` (jsx) |
| `apps/desktop/src/components/tones/ToneSelect.tsx` | `MenuPopoverBuilder:198` (jsx), `Tooltip:204` (jsx), `Select:289` (jsx), `ToneManagementMenu:318` (jsx) |
| `apps/desktop/src/components/transcriptions/RetranscribeDialog.tsx` | `Dialog:171` (jsx), `Select:188` (jsx), `Select:220` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptRow.tsx` | `TranscriptionOptionsMenu:284` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptionDetailsDialog.tsx` | `Dialog:206` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptionOptionsMenu.tsx` | `Tooltip:707` (jsx), `HistoryActionTooltip:767` (jsx), `HistoryActionTooltip:816` (jsx), `MenuPopoverBuilder:850` (jsx), `HistoryActionTooltip:858` (jsx) |
| `apps/desktop/src/components/transcriptions/TranscriptionsPage.tsx` | `Dialog:295` (jsx), `Select:352` (jsx), `Select:388` (jsx), `ImportAudioDialog:518` (jsx) |
| `apps/desktop/src/preview/PreviewRoot.tsx` | `Select:140` (jsx), `Tooltip:179` (jsx), `ChangelogDialog:223` (jsx), `GpuMigrationDialog:228` (jsx), `ClearLocalDataDialog:245` (jsx), `ElevationDeclinedDialog:246` (jsx), `UpdateDialog:247` (jsx) |

## Runtime reconciliation, measured in Chromium

The table above lists where overlay code exists. This section records the subset that has been
driven in a real browser and what it did, so a later pass can tell a measured row from a syntactic
one. Every row was measured against the simulated desktop, which renders the shipped components
against the fake Tauri bridge.

Running it again takes three commands. `node scripts/verify/ui-harness.mjs setup` puts Chromium and
playwright-core under `/tmp`, `pnpm --filter desktop dev:preview` serves the app on port 1420, and a
script driving `playwright-core` with `PLAYWRIGHT_CHROMIUM_PATH=/tmp/chr/chromium` and
`LD_LIBRARY_PATH=/tmp/lib:/tmp/chr` reads every value back from the live DOM. Import
`/tmp/ui-capture-deps/node_modules/playwright-core/index.mjs` directly, because ESM ignores
`NODE_PATH`.

Measured at 1180 by 820 and 430 by 620, in both colour schemes. Ten surface groups carry
runtime evidence; the remaining candidates in the table above are still syntactic only:

| Surface | Route | What was verified |
| --- | --- | --- |
| theme menu | any | keyboard open sets `aria-expanded`, focus enters the menu, Escape closes and returns focus to the trigger, the box stays inside the viewport |
| profile dialog | `/dashboard` | `aria-labelledby` resolves, fourteen Tab presses stay inside, Escape closes and returns focus to the trigger |
| microphone dialog | `/dashboard/settings/dictation` | a device listbox inside the dialog closes on the first Escape while the dialog survives, a second Escape closes it, focus lands on the row |
| history row context menu | `/dashboard/transcriptions` | right-click opens five items, the box stays inside the viewport, ArrowDown drives `aria-activedescendant` to a `menuitem`, Escape closes |
| history row options menu | `/dashboard/transcriptions` | Enter opens it with focus on the first item, Escape returns focus to the button and clears `aria-expanded` |
| thread options menu | `/dashboard/chats` | opens on a real click for a row that is not selected, Escape returns focus to the button, holds at 430 by 620 with the list drawer open |
| thread delete | `/dashboard/chats` | the row disappears, the menu closes, focus moves to the next thread rather than the body |
| history actions | `/dashboard/transcriptions` | Tab reaches Play, Copy text, Retranscribe, Options, Show more and Details in order, per row |
| new style wizard | `/dashboard/styling` | Escape after typing a name opens the discard confirm instead of dropping the input |
| discard confirm | `/dashboard/styling` | stacks over the wizard at both widths, ten Tab presses stay inside it, Escape closes only the confirm, the wizard keeps the typed name, focus returns to the input |

Three negative results matter as much as the passes. With two dialogs stacked, MUI already marks the
one behind and the page behind it with `aria-hidden="true"` on their portal nodes, leaving only the
topmost dialog exposed, so a later pass should not add its own hiding. Two more follow. ArrowDown in the history context menu keeps DOM
focus on the `role="menu"` element and moves `aria-activedescendant` instead, which is a correct
menu pattern and not a missing focus call. Escape after a mouse right-click on a row with nothing
focused beforehand lands on `body`, which is what the restore contract specifies, so a later pass
should not "fix" either one.

## Snapshot scope and status

This refreshed snapshot was generated with `node apps/desktop/scripts/overlay-discovery.mjs` after merging base `506f8aa5f`, which added the native caption overlay, and adding the `viewport` token module: **175 syntactic candidates across 85 files** in **770 non-test TypeScript source files**. The new candidate is the maximize cell's tooltip in `TitleBar.tsx`, which the caption overlay drives from a native hover event. The generated line references reflect the merged source tree. This is still only candidate discovery. The rows have not each been reconciled to runtime instances, routes, states, keyboard/pointer behavior, themes, locales or native WebView behavior. The separate queue and interaction notes remain partial, not a declaration that any row is closed. The `ActivityHeatmap` tooltip candidate is removed because the overlapping popup was replaced by an inline persistent detail surface. Regenerate this snapshot after any later production-source changes; line numbers and false-positive candidates are not stable IDs.
