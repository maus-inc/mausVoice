# Runtime overlay instance audit (issue 437)

This is the per-instance interaction audit the overlay queue lacked. It records 20
overlay instances that the real preview app mounts. Each has a before frame from
base `6f49a2c2`, an after frame from head `acc1d607`, both themes, the accessible
name the runtime exposes, and what Escape does.

It does not claim to audit the native pill, the Windows installer, OS display
scaling, or assistive technology. Those need a packaged app on each platform. This
Linux sandbox has no `pkg-config`, no GTK development files, and no native WebView.
The gap is listed at the end.

## Method

- After frames: `pnpm --filter desktop dev:preview` on port 1420 at head `acc1d607`,
  scenario Populated workspace, preview tooltip dismissed.
- Before frames: a clean worktree at `/tmp/base437` checked out at base `6f49a2c2`,
  same command on port 1421.
- Browser: `/usr/bin/chromium` driven by `playwright-core`, viewport 1024 by 760,
  `colorScheme` dark and light.
- For each instance: open the trigger, wait for a `dialog` or `menu`, read its role
  and `aria-labelledby` text, screenshot, press Escape, then read
  `document.activeElement` and count open surfaces.
- Pixel deltas: full-viewport `pixelmatch` at threshold 0.1. A constant light delta
  of about 1,668 pixels appears across pairs and is a global build difference, not
  an overlay change. Read the larger per-instance numbers.
- Base caveat: the worktree reused the head `node_modules` and built `@maus-inc/*`
  packages, so shared package code is head while `apps/desktop/src` is base. Every
  overlay audited here lives in `apps/desktop/src`.

## Audited instances

| # | Instance | Surface | Trigger | Dark before and after | Light before and after | Pixel delta dark / light |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `theme-menu` | menu "Theme settings" | Title bar > Theme settings | [dark before](../assets/437-runtime-audit/theme-menu-dark-before.png) [dark after](../assets/437-runtime-audit/theme-menu-dark-after.png) | [light before](../assets/437-runtime-audit/theme-menu-light-before.png) [light after](../assets/437-runtime-audit/theme-menu-light-after.png) | 13096px (1.68%) / 12304px (1.58%) |
| 2 | `profile-dialog` | dialog "Edit profile" | Profile button | [dark before](../assets/437-runtime-audit/profile-dialog-dark-before.png) [dark after](../assets/437-runtime-audit/profile-dialog-dark-after.png) | [light before](../assets/437-runtime-audit/profile-dialog-light-before.png) [light after](../assets/437-runtime-audit/profile-dialog-light-after.png) | 4041px (0.52%) / 5929px (0.76%) |
| 3 | `account-delete` | dialog "Delete account" | Settings > Account > Delete account | [dark before](../assets/437-runtime-audit/account-delete-dark-before.png) [dark after](../assets/437-runtime-audit/account-delete-dark-after.png) | [light before](../assets/437-runtime-audit/account-delete-light-before.png) [light after](../assets/437-runtime-audit/account-delete-light-after.png) | 40px (0.01%) / 1668px (0.21%) |
| 4 | `account-clear-data` | dialog "Clear local data" | Settings > Account > Clear local data | [dark before](../assets/437-runtime-audit/account-clear-data-dark-before.png) [dark after](../assets/437-runtime-audit/account-clear-data-dark-after.png) | [light before](../assets/437-runtime-audit/account-clear-data-light-before.png) [light after](../assets/437-runtime-audit/account-clear-data-light-after.png) | 40px (0.01%) / 1668px (0.21%) |
| 5 | `dictation-microphone` | dialog "Microphone settings" | Settings > Dictation > Microphone | [dark before](../assets/437-runtime-audit/dictation-microphone-dark-before.png) [dark after](../assets/437-runtime-audit/dictation-microphone-dark-after.png) | [light before](../assets/437-runtime-audit/dictation-microphone-light-before.png) [light after](../assets/437-runtime-audit/dictation-microphone-light-after.png) | 128px (0.02%) / 1668px (0.21%) |
| 6 | `dictation-audio` | dialog "Audio" | Settings > Dictation > Audio | [dark before](../assets/437-runtime-audit/dictation-audio-dark-before.png) [dark after](../assets/437-runtime-audit/dictation-audio-dark-after.png) | [light before](../assets/437-runtime-audit/dictation-audio-light-before.png) [light after](../assets/437-runtime-audit/dictation-audio-light-after.png) | 21122px (2.71%) / 114320px (14.69%) |
| 7 | `dictation-voice` | dialog "Voice activation" | Settings > Dictation > Hands-free voice activation | [dark before](../assets/437-runtime-audit/dictation-voice-dark-before.png) [dark after](../assets/437-runtime-audit/dictation-voice-dark-after.png) | [light before](../assets/437-runtime-audit/dictation-voice-light-before.png) [light after](../assets/437-runtime-audit/dictation-voice-light-after.png) | 40px (0.01%) / 1668px (0.21%) |
| 8 | `dictation-insertion` | dialog "Text insertion options" | Settings > Dictation > Text insertion options | [dark before](../assets/437-runtime-audit/dictation-insertion-dark-before.png) [dark after](../assets/437-runtime-audit/dictation-insertion-dark-after.png) | [light before](../assets/437-runtime-audit/dictation-insertion-light-before.png) [light after](../assets/437-runtime-audit/dictation-insertion-light-after.png) | 40px (0.01%) / 1668px (0.21%) |
| 9 | `privacy-multidevice` | dialog "Multi-device" | Settings > Privacy and data > Multi-device | [dark before](../assets/437-runtime-audit/privacy-multidevice-dark-before.png) [dark after](../assets/437-runtime-audit/privacy-multidevice-dark-after.png) | [light before](../assets/437-runtime-audit/privacy-multidevice-light-before.png) [light after](../assets/437-runtime-audit/privacy-multidevice-light-after.png) | 40px (0.01%) / 1668px (0.21%) |
| 10 | `privacy-backup` | dialog "Create a backup" | Settings > Privacy and data > Create a backup | [dark before](../assets/437-runtime-audit/privacy-backup-dark-before.png) [dark after](../assets/437-runtime-audit/privacy-backup-dark-after.png) | [light before](../assets/437-runtime-audit/privacy-backup-light-before.png) [light after](../assets/437-runtime-audit/privacy-backup-light-after.png) | 40px (0.01%) / 1668px (0.21%) |
| 11 | `system-diagnostics` | dialog "Diagnostics" | Settings > System > Diagnostics | [dark before](../assets/437-runtime-audit/system-diagnostics-dark-before.png) [dark after](../assets/437-runtime-audit/system-diagnostics-dark-after.png) | [light before](../assets/437-runtime-audit/system-diagnostics-light-before.png) [light after](../assets/437-runtime-audit/system-diagnostics-light-after.png) | 16906px (2.17%) / 42749px (5.49%) |
| 12 | `system-permissions` | dialog "Configure input permissions" | Settings > System > Configure input permissions | [dark before](../assets/437-runtime-audit/system-permissions-dark-before.png) [dark after](../assets/437-runtime-audit/system-permissions-dark-after.png) | [light before](../assets/437-runtime-audit/system-permissions-light-before.png) [light after](../assets/437-runtime-audit/system-permissions-light-after.png) | 40px (0.01%) / 1668px (0.21%) |
| 13 | `ai-transcription` | dialog "AI transcription" | Settings > AI and models > On this computer | [dark before](../assets/437-runtime-audit/ai-transcription-dark-before.png) [dark after](../assets/437-runtime-audit/ai-transcription-dark-after.png) | [light before](../assets/437-runtime-audit/ai-transcription-light-before.png) [light after](../assets/437-runtime-audit/ai-transcription-light-after.png) | 0px (0%) / 519px (0.07%) |
| 14 | `history-options` | menu "Options" | History > row Options | [dark before](../assets/437-runtime-audit/history-options-dark-before.png) [dark after](../assets/437-runtime-audit/history-options-dark-after.png) | [light before](../assets/437-runtime-audit/history-options-light-before.png) [light after](../assets/437-runtime-audit/history-options-light-after.png) | 35px (0%) / 24px (0%) |
| 15 | `history-details` | dialog "Transcription Details" | History > row Transcription Details | [dark before](../assets/437-runtime-audit/history-details-dark-before.png) [dark after](../assets/437-runtime-audit/history-details-dark-after.png) | [light before](../assets/437-runtime-audit/history-details-light-before.png) [light after](../assets/437-runtime-audit/history-details-light-after.png) | 40px (0.01%) / 1668px (0.21%) |
| 16 | `dictionary-add` | dialog "Add term" | Dictionary > Add | [dark before](../assets/437-runtime-audit/dictionary-add-dark-before.png) [dark after](../assets/437-runtime-audit/dictionary-add-dark-after.png) | [light before](../assets/437-runtime-audit/dictionary-add-light-before.png) [light after](../assets/437-runtime-audit/dictionary-add-light-after.png) | 18504px (2.38%) / 89454px (11.49%) |
| 17 | `dictionary-context` | menu "Context menu" | Dictionary > row right-click | [dark before](../assets/437-runtime-audit/dictionary-context-dark-before.png) [dark after](../assets/437-runtime-audit/dictionary-context-dark-after.png) | [light before](../assets/437-runtime-audit/dictionary-context-light-before.png) [light after](../assets/437-runtime-audit/dictionary-context-light-after.png) | 101px (0.01%) / 79px (0.01%) |
| 18 | `styles-more` | menu "More options for Polished" | Styles > More options for Polished | [dark before](../assets/437-runtime-audit/styles-more-dark-before.png) [dark after](../assets/437-runtime-audit/styles-more-dark-after.png) | [light before](../assets/437-runtime-audit/styles-more-light-before.png) [light after](../assets/437-runtime-audit/styles-more-light-after.png) | 5021px (0.65%) / 4934px (0.63%) |
| 19 | `styles-add` | menu "Add Style" | Styles > Add Style | [dark before](../assets/437-runtime-audit/styles-add-dark-before.png) [dark after](../assets/437-runtime-audit/styles-add-dark-after.png) | [light before](../assets/437-runtime-audit/styles-add-light-before.png) [light after](../assets/437-runtime-audit/styles-add-light-after.png) | 6712px (0.86%) / 6564px (0.84%) |
| 20 | `ai-provider` | dialog "AI post processing" | Settings > AI and models > Add API key | [dark before](../assets/437-runtime-audit/ai-provider-dark-before.png) [dark after](../assets/437-runtime-audit/ai-provider-dark-after.png) | [light before](../assets/437-runtime-audit/ai-provider-light-before.png) [light after](../assets/437-runtime-audit/ai-provider-light-after.png) | 40px (0.01%) / 1668px (0.21%) |

## Interaction results

| # | Instance | Escape closes | Focus returns to | Surfaces left open | Notes |
| --- | --- | --- | --- | --- | --- |
| 1 | `theme-menu` | yes | Theme settings | 0 |  |
| 2 | `profile-dialog` | yes | Profile button | 0 |  |
| 3 | `account-delete` | yes | Delete account row | 0 | Type delete to confirm; the destructive action is gated. |
| 4 | `account-clear-data` | yes | Clear local data row | 0 |  |
| 5 | `dictation-microphone` | yes | Microphone row | 0 |  |
| 6 | `dictation-audio` | yes | Audio row | 0 | Largest delta. Head adds the interaction feedback row. |
| 7 | `dictation-voice` | yes | Voice activation row | 0 |  |
| 8 | `dictation-insertion` | yes | Text insertion row | 0 |  |
| 9 | `privacy-multidevice` | yes | Multi-device row | 0 |  |
| 10 | `privacy-backup` | yes | Create a backup row | 0 |  |
| 11 | `system-diagnostics` | yes | Diagnostics row | 0 | Head replaces raw IDs with Open logs folder and the support-bundle warning. |
| 12 | `system-permissions` | yes | Configure input permissions row | 0 |  |
| 13 | `ai-transcription` | yes | On this computer card | 0 |  |
| 14 | `history-options` | yes | Options button | 0 | Export, Transcription Details, Delete. |
| 15 | `history-details` | yes | Transcription Details button | 0 |  |
| 16 | `dictionary-add` | yes | Add button | 0 | Head adds the add-words explanation and the multi-line hint. |
| 17 | `dictionary-context` | yes | Original input | 0 | Text-editing items. Row delete acts immediately; there is no confirm dialog. |
| 18 | `styles-more` | yes | More options button | 0 |  |
| 19 | `styles-add` | yes | Add Style button | 0 | New style picker with the style list. |
| 20 | `ai-provider` | yes | Add API key button | 0 | Opened by Add API key; titled AI post processing. |

## What the captures show

- Menus are named from their trigger. The Theme, History options and Styles menus
  resolve a `menu` accessible name from the trigger button, not from a separate
  hidden label.
- Escape closes every audited surface and returns focus to the trigger, including
  the History details dialog and the dictionary context menu.
- `Terms & conditions` is not a dialog. It raises a status region and opens the
  external terms, so it is excluded from the overlay table even though the scanner
  counts it.
- Dictionary row delete acts immediately. It does not open a confirm dialog. The
  right-click menu holds text-editing items, not row actions.
- `Add API key` opens the dialog titled `AI post processing`.
- The largest changes between base and head are Diagnostics, Audio, Add term, the
  theme menu, and the Styles menus. Small instances such as Delete account and
  Clear local data render the same at both commits.

## Scanner false negatives found by driving the app

Three audited owners are absent from the 169-site scan:

- `apps/desktop/src/components/settings/ClearLocalDataDialog.tsx`
- `apps/desktop/src/components/settings/CreateBackupDialog.tsx`
- `apps/desktop/src/components/dictionary/DictionaryRow.tsx`

The scan also cannot see the theme, History options and Styles menus as separate
instances, because they resolve through wrappers. A candidate count is a lower
bound, not an inventory.

## Candidate reconciliation

The scan reports 169 sites across 84 files. Classification: 25 shared primitive,
22 dialog owner, 12 dialog caller, 11 form control, 7 tooltip caller, 6 menu or tip
caller, 1 other. 17 of the 20 audited owners appear in the scan. The three above do
not appear.

<details><summary>All 84 candidate files</summary>

| File | Sites | Class | Audited |
| --- | --- | --- | --- |
| `components/chats/ConversationListItem.tsx` | MenuPopoverBuilder:172 | menu or tip caller | no |
| `components/common/ConditionalTooltip.tsx` | Tooltip:17 | shared primitive | no |
| `components/common/ConfirmDialog.tsx` | Dialog:318 | shared primitive | no |
| `components/common/MenuPopover.tsx` | Popover:156, Popover:301, MenuPopover:451 | shared primitive | no |
| `components/common/OverflowTypography.tsx` | Tooltip:79 | shared primitive | no |
| `components/common/PromptLeave.tsx` | Dialog:49 | shared primitive | no |
| `components/common/Section.tsx` | Tooltip:77 | shared primitive | no |
| `components/common/StatusTooltip.tsx` | Tooltip:16 | shared primitive | no |
| `components/common/ToolParamsTooltip.tsx` | Popover:63 | shared primitive | no |
| `components/common/ToolPermissionPrompt.tsx` | ToolParamsTooltip:111 | shared primitive | no |
| `components/common/useContextMenu.tsx` | ContextMenu:388 | shared primitive | no |
| `components/dashboard/DashboardPage.tsx` | FeatureReleaseDialog:48, PermissionsDialog:49, TranscriptionDetailsDialog:50, TipToaster:51, DashboardMenu:66 | dialog caller | no |
| `components/dashboard/FeatureReleaseDialog.tsx` | Dialog:379 | dialog owner | no |
| `components/dashboard/PermissionsDialog.tsx` | Dialog:318 | dialog owner | yes |
| `components/dictionary/AddTermDialog.tsx` | ConfirmDialog:494, Dialog:656 | shared primitive | yes |
| `components/dictionary/DictionaryPage.tsx` | AddTermDialog:236 | dialog caller | no |
| `components/dictionary/DictionaryRowActions.tsx` | StatusTooltip:24 | shared primitive | no |
| `components/home/GettingStartedList.tsx` | Tooltip:62 | tooltip caller | no |
| `components/home/HomeAnalyticsGrid.tsx` | Tooltip:169 | tooltip caller | no |
| `components/microphone/MicrophoneSelector.tsx` | Select:203 | form control | no |
| `components/onboarding/PersonalCredentialsForm.tsx` | ConfirmDialog:192 | shared primitive | no |
| `components/onboarding/SignInAccountStep.tsx` | Dialog:112, ConfirmDialog:132 | shared primitive | no |
| `components/onboarding/TipToaster.tsx` | VoiceTypingTipCard:207, TipCard:223, VoiceTypingTipCard:308 | menu or tip caller | no |
| `components/onboarding/TutorialForm.tsx` | BouncyTooltip:206, BouncyTooltip:220 | tooltip caller | no |
| `components/root/AppWithLoading.tsx` | ElevationDeclinedDialog:148, ClearLocalDataDialog:151, UpdateDialog:156 | dialog caller | no |
| `components/root/ChangelogDialog.tsx` | Dialog:297 | dialog owner | no |
| `components/root/ElevationDeclinedDialog.tsx` | Dialog:42 | dialog owner | no |
| `components/root/GpuMigrationDialog.tsx` | Dialog:34 | dialog owner | no |
| `components/root/Header.tsx` | GpuMigrationDialog:179 | dialog caller | no |
| `components/root/RootDialogs.tsx` | RetranscribeDialog:23, ToneEditorDialog:24, AITranscriptionDialog:25, AIPostProcessingDialog:26, AIAgentModeDialog:27, ProfileDialog:28, MicrophoneDialog:29, AudioDialog:30, ShortcutsDialog:31, CreateBackupDialog:32, RestoreBackupDialog:33, DeleteAccountDialog:34, ChangePasswordDialog:35, MultiDeviceDialog:36, DictationLanguageDialog:37, StyleHotkeysDialog:38, AppKeybindingsDialog:39, DiagnosticsDialog:40 | dialog caller | no |
| `components/root/SenderReceiverChip.tsx` | Tooltip:35 | tooltip caller | no |
| `components/root/ThemeModeToggle.tsx` | Menu:226 | menu or tip caller | yes |
| `components/root/UpdateDialog.tsx` | Dialog:345, ChangelogDialog:473 | dialog owner | no |
| `components/settings/AIAgentModeDialog.tsx` | Dialog:132, Dialog:300 | dialog owner | no |
| `components/settings/AIPostProcessingDialog.tsx` | Dialog:132 | dialog owner | yes |
| `components/settings/AITranscriptionConfiguration.tsx` | Select:856, Select:906 | form control | no |
| `components/settings/AITranscriptionDialog.tsx` | Dialog:27 | dialog owner | yes |
| `components/settings/ApiKeyList.tsx` | OpenRouterModelPicker:677, OllamaModelPicker:691, OpenAICompatibleModelPicker:708, GenericModelPicker:722, Autocomplete:799, Tooltip:882, Dialog:1700 | dialog caller | no |
| `components/settings/AppKeybindingsDialog.tsx` | Dialog:87, Select:128, Select:210, Select:432, Select:475 | dialog owner | yes |
| `components/settings/AudioDialog.tsx` | Dialog:71 | dialog owner | yes |
| `components/settings/BackupDialogShell.tsx` | Dialog:45 | dialog caller | no |
| `components/settings/ChangePasswordDialog.tsx` | Dialog:102 | dialog owner | no |
| `components/settings/DeleteAccountDialog.tsx` | Dialog:276 | dialog owner | yes |
| `components/settings/DiagnosticsDialog.tsx` | Dialog:211 | dialog owner | yes |
| `components/settings/DictationLanguageDialog.tsx` | Select:102, Dialog:358 | dialog owner | no |
| `components/settings/FreeSoloModelAutocomplete.tsx` | Autocomplete:63 | form control | no |
| `components/settings/LocalStyleProfilesSettings.tsx` | SettingSelect:453, SettingSelect:486, SettingSelect:665, SettingSelect:871, SettingSelect:900, SettingSelect:942, SettingSelect:977, SettingSelect:1011, SettingSelect:1043, ConfirmDialog:1954 | shared primitive | no |
| `components/settings/MicrophoneDialog.tsx` | Dialog:398 | dialog owner | yes |
| `components/settings/MultiDeviceDialog.tsx` | Dialog:342, Select:372, Select:393, Dialog:491, Select:1392, Dialog:1535, PairDeviceDialog:1582, ImportInviteDialog:1596 | dialog owner | yes |
| `components/settings/OllamaModelPicker.tsx` | FreeSoloModelAutocomplete:157 | form control | no |
| `components/settings/OpenAICompatibleModelPicker.tsx` | FreeSoloModelAutocomplete:249 | form control | no |
| `components/settings/OpenRouterProviderRouting.tsx` | Select:152 | form control | no |
| `components/settings/PillLoadingIndicatorSetting.tsx` | SettingSelect:137 | form control | no |
| `components/settings/PillLocateModifierSetting.tsx` | SettingSelect:95 | form control | no |
| `components/settings/ProfileDialog.tsx` | Dialog:306, ConfirmDialog:435 | shared primitive | yes |
| `components/settings/ProviderFormFields.tsx` | Tooltip:68 | tooltip caller | no |
| `components/settings/SettingRowControls.tsx` | Select:66 | form control | no |
| `components/settings/SettingSummaryRow.tsx` | ConditionalTooltip:218 | shared primitive | no |
| `components/settings/ShortcutsDialog.tsx` | Dialog:181 | dialog owner | no |
| `components/settings/StyleHotkeysDialog.tsx` | Dialog:580 | dialog owner | no |
| `components/settings/UpdateChannelSetting.tsx` | ConfirmDialog:177 | shared primitive | no |
| `components/settings/VoiceActivationSettingsSection.tsx` | ConfirmDialog:1661, SettingSelect:2027, Dialog:2227, VoiceActivationDialog:2478 | shared primitive | yes |
| `components/settings/pages/AppearanceSettingsPage.tsx` | PartyPopper:205 | other candidate | no |
| `components/settings/pages/DictationSettingsPage.tsx` | SettingSelect:323 | form control | no |
| `components/settings/pages/PrivacyDataSettingsPage.tsx` | ConfirmDialog:253 | shared primitive | no |
| `components/settings/pages/SystemSettingsPage.tsx` | ConfirmDialog:273 | shared primitive | no |
| `components/styling/AppStylingLayout.tsx` | ToneSelect:159 | form control | no |
| `components/styling/AppStylingRow.tsx` | ToneSelect:154, MenuPopoverBuilder:174 | menu or tip caller | yes |
| `components/styling/ManualAddStyle.tsx` | MenuPopoverBuilder:146 | menu or tip caller | yes |
| `components/styling/ManualStylingRow.tsx` | ConfirmDialog:220, StatusTooltip:259, MenuPopoverBuilder:267, ToneDeleteDialog:429 | shared primitive | no |
| `components/styling/StylingDialog.tsx` | Dialog:52, StatusTooltip:76, Tooltip:85 | shared primitive | no |
| `components/styling/StylingPage.tsx` | StylingDialog:25 | dialog caller | no |
| `components/tones/ToneCreateDiscard.tsx` | ConfirmDialog:17 | shared primitive | no |
| `components/tones/ToneCreateWizard.tsx` | Dialog:207 | dialog caller | no |
| `components/tones/ToneEditConfirmations.tsx` | ConfirmDialog:22, ConfirmDialog:36 | shared primitive | no |
| `components/tones/ToneEditForm.tsx` | Dialog:103 | dialog caller | no |
| `components/tones/ToneEditorDialog.tsx` | ToneEditDialog:30 | dialog owner | no |
| `components/tones/ToneSelect.tsx` | MenuPopoverBuilder:198, Tooltip:204, Select:289, ToneManagementMenu:318 | tooltip caller | no |
| `components/transcriptions/RetranscribeDialog.tsx` | Dialog:171, Select:188, Select:220 | dialog owner | no |
| `components/transcriptions/TranscriptRow.tsx` | TranscriptionOptionsMenu:278 | menu or tip caller | no |
| `components/transcriptions/TranscriptionDetailsDialog.tsx` | Dialog:206 | dialog owner | yes |
| `components/transcriptions/TranscriptionOptionsMenu.tsx` | Tooltip:706, HistoryActionTooltip:766, HistoryActionTooltip:815, MenuPopoverBuilder:849, HistoryActionTooltip:857 | tooltip caller | yes |
| `components/transcriptions/TranscriptionsPage.tsx` | Dialog:293, Select:350, Select:386, ImportAudioDialog:519 | dialog caller | no |
| `preview/PreviewRoot.tsx` | Select:132, Tooltip:168, ClearLocalDataDialog:202 | dialog caller | no |


</details>

## Remaining gaps

- Native pill. The GTK overlay has no DOM, and the pill harness needs the vendored
  sysroot and a Rust build. Measured here: `pkg-config` is absent and `gtk+-3.0` is
  absent, so neither the pill nor `cargo clippy` for `apps/desktop/src-tauri` can
  run in this sandbox.
- Windows installer, macOS WKWebView, OS display scaling at 125, 150 and 200
  percent, and screen-reader output are not verified here. CI covers build and Rust
  gates per platform. It does not drive these overlays.
- The remaining caller files reuse the audited primitives but carry their own
  content. They are classified, not individually driven.
- The queue at [437-overlay-audit-queue.md](437-overlay-audit-queue.md) remains the
  candidate list for the native and platform surfaces this record does not cover.

## Reproduce

```bash
pnpm install
pnpm --filter desktop dev:preview                      # head, port 1420

git worktree add --detach /tmp/base437 6f49a2c2
ln -sfn "$PWD/node_modules" /tmp/base437/node_modules
ln -sfn "$PWD/apps/desktop/node_modules" /tmp/base437/apps/desktop/node_modules
(cd /tmp/base437/apps/desktop && VITE_FLAVOR=preview "$PWD/apps/desktop/node_modules/.bin/vite" \
  --mode preview --port 1421 --host 0.0.0.0)           # base, port 1421

npm install --prefix /tmp/ui-capture-deps playwright-core@1.49.1
npm install --prefix /tmp/imgdiff pngjs pixelmatch
# drive each trigger, screenshot dark and light, then diff before and after
```

The after frames come from head `acc1d607`. The before frames come from base
`6f49a2c2`. The base worktree is temporary and is not committed.
