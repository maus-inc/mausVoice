# Runtime overlay instance audit (issue 437)

This is the per-instance interaction audit the overlay queue lacked. The seven round
tables below hold 85 rows and 84 unique instance ids, because `dictation-language` is
driven in two rounds. Every row carries at least one dark frame and at least one light
frame, the record holds 326 relative links to 325 files, and every one of those links
resolves in the tree. A status-only trigger that renders no overlay, `system-terms`, is
recorded in the accessibility section rather than in a table. The composition of each
round is in its section heading.

- Core 20: head `acc1d607`, base `6f49a2c2`.
- Expanded 23: head `273bd0fc`, base `00bbb61b`.
- State-gated 18 triggers (17 surfaces): head `ceabb562` with the preview capture
  mode, base `00bbb61b` with the same patch.
- State-gated II 15 surfaces: head `fbf40e07`, base `1e6ad235`, with the `styling-app`,
  `openrouter-picker`, `multi-device`, `tone-editor-custom` and `styling-view-tone`
  drivers added to `dialog-capture.ts`. The product UI code is unchanged; the round
  adds capture drivers and assets only.
- Round numbers here match the pull request's round log. Round five inspected the
  installers and round six merged the base, so neither produced a frame and neither
  has a section.

The product UI code is identical across the three heads and the three bases. `git diff
--stat acc1d607..273bd0fc -- apps/desktop/src apps/desktop/src-tauri packages
apps/preview` is empty, and the same diff for `6f49a2c2..00bbb61b` is empty. The
state-gated round adds only `apps/desktop/src/preview/dialog-capture.ts` and the
capture mounts in `PreviewRoot.tsx`. All three rounds describe the same running
product UI. The fourth round changes `apps/desktop/src/preview/dialog-capture.ts`
only, so `git diff --stat c3eff36a..fbf40e07 -- apps/desktop/src
apps/desktop/src-tauri packages apps/preview` lists that file alone.

Each instance has dark and light frames, the accessible name the runtime exposes, an
accessibility-tree snapshot, an Escape result and a focus-return result. Ten
representative overlays also have 150 percent and 200 percent scaling measurements.

It does not claim a packaged native WebView, the Windows installer, OS display
scaling inside a packaged app, a real screen reader, or real audio output. The
measurements and the exact gap are at the end.

## Method

- Core after frames: `pnpm --filter desktop dev:preview` on port 1420 at head
  `acc1d607`, scenario Populated workspace, preview tooltip dismissed.
- Core before frames: a sibling worktree at `../mausVoice-base437` checked out at base `6f49a2c2`,
  the same command on port 1421.
- Expanded after frames: the same preview server at head `273bd0fc` on port 1420.
- Expanded before frames: the same worktree moved to base `00bbb61b` on port 1421.
- Browser: `/usr/bin/chromium` driven by `playwright-core`, viewport 1024 by 760,
  `colorScheme` dark and light.
- Core capture: open the trigger, read the role and `aria-labelledby` text,
  screenshot, press Escape, then read `document.activeElement` and the surface count.
- Expanded capture: direct route URLs from `apps/desktop/src/router.tsx`, 22 triggers,
  role and accessible name, screenshot, CDP `Accessibility.getFullAXTree`, Escape,
  except tooltips where the pointer moved away, then count visible surfaces of the
  same role.
- Scaling: a 1024 by 760 physical window at 1.5x (683 by 507 logical) and 2x (512 by
  380 logical) with `deviceScaleFactor`. The measurement uses the scroll paper, not
  the inner list, and records internal scroll.
- Pixel deltas: full-viewport `pixelmatch` at threshold 0.1. A constant light delta
  of about 1,745 pixels appears across the expanded pairs. Read the larger
  per-instance numbers.
- Native WebView: `cargo build --locked` in `apps/desktop/src-tauri`, launch under
  Xvfb 1280 by 800, xdotool clicks, `import` screenshots, light and dark
  `GTK_THEME`.
- Base caveat: the worktree reused the head `node_modules` and built `@maus-inc/*`
  packages, so shared package code is head while `apps/desktop/src` is base. Every
  overlay audited here lives in `apps/desktop/src`.

## Core instances (20)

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

Base correction, 2026-12-26. The merge of `0.1.6` at `50ffe2ea` brought
`c6578ac7b desktop: remove dictionary row right-click delete menu` and
`faa678f64 desktop: replace dictionary row trash icon with minus`. Row 17 is
therefore a surface the base removed, and its frames stay as the base-versus-head
comparison at the head they were taken rather than as a description of the merged
tree. At that head the delete control is the Minus button in
`apps/desktop/src/components/dictionary/DictionaryRowActions.tsx` named
`Delete dictionary item {term}`, and `handleDelete` still writes without a
confirmation step, so row 22 keeps its recorded result. The managed badge keeps
the `StatusTooltip` this branch gave it, because a disabled button cannot open
its label for a keyboard user, so the base's icon and menu removal stand while
the status stays readable.

The later base tip, at `3efc5d6b`, deletes
`apps/desktop/src/components/common/PromptLeave.tsx` as a module no import reaches,
so the state-gated dialogs table drops its `prompt-leave` row and now holds 16 rows
for sixteen surfaces. A dialog the merged app cannot render is not evidence of a
surface, and the two frames went with the row.


## Core interaction results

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

## Expanded instances (23 triggers, 20 overlays)

These cover the remaining reachable routes in `apps/desktop/src/router.tsx`: 20
overlays and 3 status-only triggers. Three dashboard tips are new at head and have no
base control.

| # | Instance | Surface | Trigger | Dark before and after | Light | Pixel delta dark / light | Accessibility tree | Opened surface closes | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `dashboard-tip-apps` | tooltip "Dictate text into 3 different applications. " | Dashboard > Use mausVoice in 3 different apps > More information | [dark before](../assets/437-runtime-audit/expanded/dashboard-tip-apps-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/dashboard-tip-apps-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/dashboard-tip-apps-light-after.webp) | n/a / n/a | tooltip "Dictate text into 3 different "; slider "Playback position"; slider "Playback position" | yes | New at head. Base has no More information control. |
| 2 | `dashboard-tip-style` | tooltip "Go to the Styles page and choose a writing s" | Dashboard > Select a different writing style > More information | [dark before](../assets/437-runtime-audit/expanded/dashboard-tip-style-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/dashboard-tip-style-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/dashboard-tip-style-light-after.webp) | n/a / n/a | tooltip "Go to the Styles page and choo"; slider "Playback position"; slider "Playback position" | yes | New at head. Base has no More information control. |
| 3 | `dashboard-tip-dictionary` | tooltip "Open the Dictionary page and add a glossary " | Dashboard > Add a word to your dictionary > More information | [dark before](../assets/437-runtime-audit/expanded/dashboard-tip-dictionary-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/dashboard-tip-dictionary-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/dashboard-tip-dictionary-light-after.webp) | n/a / n/a | tooltip "Open the Dictionary page and a"; slider "Playback position"; slider "Playback position" | yes | New at head. Base has no More information control. |
| 4 | `dashboard-options` | menu "ExportExportTranscription DetailsTranscripti" | Dashboard or History row > Options | [dark before](../assets/437-runtime-audit/expanded/dashboard-options-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/dashboard-options-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/dashboard-options-light-after.webp) | 15564px (2.00%) / 14327px (1.84%) | menu "Options" | yes | Same menu as History Options, reached from the dashboard row. |
| 5 | `dashboard-retranscribe` | dialog "Retranscribe" | Dashboard row > Retranscribe | [dark before](../assets/437-runtime-audit/expanded/dashboard-retranscribe-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/dashboard-retranscribe-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/dashboard-retranscribe-light-after.webp) | 7958px (1.02%) / 11048px (1.42%) | dialog "Retranscribe"; combobox "Style"; combobox "Language" | yes | Same Retranscribe dialog from the dashboard row. |
| 6 | `dashboard-details` | dialog "Transcription Details" | Dashboard row > Transcription Details | [dark before](../assets/437-runtime-audit/expanded/dashboard-details-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/dashboard-details-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/dashboard-details-light-after.webp) | 2015px (0.26%) / 3711px (0.48%) | dialog "Transcription Details" | yes | Same dialog as history-details, reached from the dashboard row. |
| 7 | `dictation-language` | listbox "Dictation language" | Settings > Dictation > Dictation language | [dark before](../assets/437-runtime-audit/expanded/dictation-language-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/dictation-language-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/dictation-language-light-after.webp) | 1570px (0.20%) / 1517px (0.19%) | listbox "Dictation language" | yes | Base listbox had no accessible name. Head names it Dictation language. |
| 8 | `dictation-multiple` | dialog "Dictation language" | Settings > Dictation > Multiple languages | [dark before](../assets/437-runtime-audit/expanded/dictation-multiple-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/dictation-multiple-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/dictation-multiple-light-after.webp) | 40px (0.01%) / 1745px (0.22%) | dialog "Dictation language"; combobox "Language 1" | yes | Dialog titled Dictation language. Manages per-language hotkeys. |
| 9 | `ai-postprocessing` | dialog "AI post processing" | Settings > AI and models > Off | [dark before](../assets/437-runtime-audit/expanded/ai-postprocessing-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/ai-postprocessing-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/ai-postprocessing-light-after.webp) | 40px (0.01%) / 1745px (0.22%) | dialog "AI post processing" | yes | Same dialog as ai-provider. The Off row reaches it. |
| 10 | `ai-assistant` | dialog "Assistant modeBeta" | Settings > AI and models > Assistant mode | [dark before](../assets/437-runtime-audit/expanded/ai-assistant-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/ai-assistant-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/ai-assistant-light-after.webp) | 487px (0.06%) / 2192px (0.28%) | dialog "Assistant mode Beta"; switch "Assistant mode" off; switch "Power mode" off | yes | Assistant mode dialog with two switches. |
| 11 | `shortcuts-hotkeys` | dialog "Keyboard shortcuts" | Settings > Shortcuts > Hotkey shortcuts | [dark before](../assets/437-runtime-audit/expanded/shortcuts-hotkeys-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/shortcuts-hotkeys-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/shortcuts-hotkeys-light-after.webp) | 40px (0.01%) / 1745px (0.22%) | dialog "Keyboard shortcuts" | yes | Keyboard shortcuts dialog. |
| 12 | `shortcuts-styles` | dialog "Style hotkeys" | Settings > Shortcuts > Style hotkeys | [dark before](../assets/437-runtime-audit/expanded/shortcuts-styles-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/shortcuts-styles-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/shortcuts-styles-light-after.webp) | 40px (0.01%) / 1745px (0.22%) | dialog "Style hotkeys" | yes | Style hotkeys dialog. |
| 13 | `appearance-pill` | listbox "Pill position modifier: Disabled" | Settings > Appearance > Pill position modifier | [dark before](../assets/437-runtime-audit/expanded/appearance-pill-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/appearance-pill-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/appearance-pill-light-after.webp) | 14px (0.00%) / 108px (0.01%) | listbox "Pill position modifier: Disabl" | yes | Base listbox had no accessible name. Head names it Pill position modifier: Disabled. |
| 14 | `appearance-loading` | listbox "Loading indicator" | Settings > Appearance > Loading indicator | [dark before](../assets/437-runtime-audit/expanded/appearance-loading-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/appearance-loading-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/appearance-loading-light-after.webp) | 73px (0.01%) / 159px (0.02%) | listbox "Loading indicator" | yes | Base listbox had no accessible name. Head names it Loading indicator. |
| 15 | `privacy-restore` | dialog "Restore from a backup" | Settings > Privacy and data > Restore from a backup | [dark before](../assets/437-runtime-audit/expanded/privacy-restore-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/privacy-restore-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/privacy-restore-light-after.webp) | 40px (0.01%) / 1745px (0.22%) | dialog "Restore from a backup" | yes | Restore from a backup dialog. |
| 16 | `system-check` | status "" | Settings > System > Check now | [dark before](../assets/437-runtime-audit/expanded/system-check-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/system-check-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/system-check-light-after.webp) | 0px (0.00%) / 96px (0.01%) | - | no overlay | No overlay. Status: Could not check for updates. Expected in the preview mock. |
| 17 | `account-signout` | status "" | Settings > Account > Sign out | [dark before](../assets/437-runtime-audit/expanded/account-signout-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/account-signout-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/account-signout-light-after.webp) | 0px (0.00%) / 96px (0.01%) | - | no overlay | No overlay. Status snackbar. |
| 18 | `transcriptions-import` | dialog "Import audio" | History > Import audio | [dark before](../assets/437-runtime-audit/expanded/transcriptions-import-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/transcriptions-import-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/transcriptions-import-light-after.webp) | 214px (0.03%) / 2131px (0.27%) | dialog "Import audio"; combobox "Style"; combobox "Language" | yes | Import audio dialog. |
| 19 | `transcriptions-retranscribe` | dialog "Retranscribe" | History row > Retranscribe | [dark before](../assets/437-runtime-audit/expanded/transcriptions-retranscribe-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/transcriptions-retranscribe-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/transcriptions-retranscribe-light-after.webp) | 214px (0.03%) / 2131px (0.27%) | dialog "Retranscribe"; combobox "Style"; combobox "Language" | yes | Same Retranscribe dialog from the History row. |
| 20 | `styling-more-email` | menu "View full promptView full promptDeselect sty" | Styles > More options for Email | [dark before](../assets/437-runtime-audit/expanded/styling-more-email-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/styling-more-email-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/styling-more-email-light-after.webp) | 4982px (0.64%) / 5010px (0.64%) | menu "More options for Email" | yes | Same menu family as styles-more, for the Email row. |
| 21 | `styling-more-notes` | menu "View full promptView full promptDeselect sty" | Styles > More options for Notes | [dark before](../assets/437-runtime-audit/expanded/styling-more-notes-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/styling-more-notes-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/styling-more-notes-light-after.webp) | 4982px (0.64%) / 5010px (0.64%) | menu "More options for Notes" | yes | Same menu family as styles-more, for the Notes row. |
| 22 | `dictionary-delete` | status "" | Dictionary row > Delete | [dark before](../assets/437-runtime-audit/expanded/dictionary-delete-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/dictionary-delete-dark-after.webp) | [light after](../assets/437-runtime-audit/expanded/dictionary-delete-light-after.webp) | 0px (0.00%) / 96px (0.01%) | - | no overlay | No confirm dialog. The row deletes immediately. |
| 23 | `chats-conversation` | menu "Context menu" | Chats > conversation row right-click | [dark before](../assets/437-runtime-audit/expanded/chats-conversation-dark-before.webp) [dark after](../assets/437-runtime-audit/expanded/chats-conversation-dark-after.webp) | [light before](../assets/437-runtime-audit/expanded/chats-conversation-light-before.webp) [light after](../assets/437-runtime-audit/expanded/chats-conversation-light-after.webp) | 7020px (0.90%) / 5330px (0.68%) | menu "Context menu"; menuitem "Delete conversation" | yes | Base menu had no accessible name; head names it Context menu. Focus returns to the conversation row. |

## State-gated dialogs (16 surfaces)

A dialog whose trigger needs an update feed, a declined elevation prompt, a
connected app cannot be reached by clicking in the seeded
preview. The preview accepts `previewDialog=<id>` and sets the state the dialog
reads, or mounts the dialog with the fixture it expects. The head runs on 1420 and
the same patch runs on the base worktree on 1421, at 1280 by 800 and device pixel
ratio 2, in dark and light. Each link is a before and after composite, the base
frame on the left and the head frame on the right. The changed column is the count
of pixels that differ by more than 12 of 255, dark then light.

| # | id | accessible name | trigger in the product | dark | light | changed | Escape | note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `shortcuts` | "Keyboard shortcuts" | Settings > Keyboard > Keyboard shortcuts | [dark](../assets/437-runtime-audit/dialogs/shortcuts-dark.webp) | [light](../assets/437-runtime-audit/dialogs/shortcuts-light.webp) | 11620px (0.28%) / 85655px (2.09%) | second press | The first Escape is recorded as a hotkey. Close closes. |
| 2 | `style-hotkeys` | "Style hotkeys" | Styles > Style hotkeys | [dark](../assets/437-runtime-audit/dialogs/style-hotkeys-dark.webp) | [light](../assets/437-runtime-audit/dialogs/style-hotkeys-light.webp) | 23498px (0.57%) / 33962px (0.83%) | closes | Content scrolls (732px in a 549px viewport); Local casual is reachable. |
| 3 | `agent-mode` | "Assistant mode Beta" | Settings > AI and models > Assistant mode | [dark](../assets/437-runtime-audit/dialogs/agent-mode-dark.webp) | [light](../assets/437-runtime-audit/dialogs/agent-mode-light.webp) | 39014px (0.95%) / 49271px (1.20%) | closes | The Beta chip joins the accessible name. |
| 4 | `dictation-language` | "Dictation language" | Settings > Dictation > Language | [dark](../assets/437-runtime-audit/dialogs/dictation-language-dark.webp) | [light](../assets/437-runtime-audit/dialogs/dictation-language-light.webp) | 59072px (1.44%) / 69289px (1.69%) | closes | Primary select and `Add language`. |
| 5 | `change-password` | "Change password" | Settings > Account > Change password | [dark](../assets/437-runtime-audit/dialogs/change-password-dark.webp) | [light](../assets/437-runtime-audit/dialogs/change-password-light.webp) | 72117px (1.76%) / 80197px (1.96%) | closes | Email comes from the preview auth fixture. |
| 6 | `retranscribe` | "Retranscribe" | History > row menu > Retranscribe | [dark](../assets/437-runtime-audit/dialogs/retranscribe-dark.webp) | [light](../assets/437-runtime-audit/dialogs/retranscribe-light.webp) | 68784px (1.68%) / 78687px (1.92%) | closes | Style "Meeting notes", language English. |
| 7 | `tone-editor` | "Edit style" | Styles > row menu > Edit style | [dark](../assets/437-runtime-audit/dialogs/tone-editor-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tone-editor-light.webp) | 23499px (0.57%) / 33964px (0.83%) | closes | Save changes stays disabled until a field changes. |
| 8 | `feature-release` | "A more powerful mausVoice" | First dashboard load after the feature date | [dark](../assets/437-runtime-audit/dialogs/feature-release-dark.webp) | [light](../assets/437-runtime-audit/dialogs/feature-release-light.webp) | 60964px (1.49%) / 76256px (1.86%) | stays open | A stepper; Next and Done move it. No `onClose` by design. |
| 9 | `elevation-declined` | "Administrator permission declined" | Windows elevation prompt declined | [dark](../assets/437-runtime-audit/dialogs/elevation-declined-dark.webp) | [light](../assets/437-runtime-audit/dialogs/elevation-declined-light.webp) | 76452px (1.87%) / 84648px (2.07%) | closes | Windows-only trigger; rendered from the preview mount. |
| 10 | `update` | "Update available" | Updater reports an available update | [dark](../assets/437-runtime-audit/dialogs/update-dark.webp) | [light](../assets/437-runtime-audit/dialogs/update-light.webp) | 62630px (1.53%) / 65406px (1.60%) | closes | The preview bridge reports version Unknown. |
| 11 | `changelog` | "What's new" | Update dialog > What's new, or Settings > About | [dark](../assets/437-runtime-audit/dialogs/changelog-dark.webp) | [light](../assets/437-runtime-audit/dialogs/changelog-light.webp) | 338795px (8.27%) / 534321px (13.04%) | closes | Error state "Could not reach the release history." with Retry, Open releases page and Close. |
| 12 | `gpu-migration` | "The GPU app is being deprecated" | Header GPU button on a GPU build | [dark](../assets/437-runtime-audit/dialogs/gpu-migration-dark.webp) | [light](../assets/437-runtime-audit/dialogs/gpu-migration-light.webp) | 52219px (1.27%) / 62147px (1.52%) | closes | Rendered from the preview mount; the real trigger is the Header button. |
| 13 | `import-audio` | "Import audio" | History > Import audio | [dark](../assets/437-runtime-audit/dialogs/import-audio-dark.webp) | [light](../assets/437-runtime-audit/dialogs/import-audio-light.webp) | 721px (0.02%) / 8685px (0.21%) | closes | Opened by the page button, not the capture mode. |
| 14 | `restore-backup` | "Restore from a backup" | Settings > Privacy and data > Restore | [dark](../assets/437-runtime-audit/dialogs/restore-backup-dark.webp) | [light](../assets/437-runtime-audit/dialogs/restore-backup-light.webp) | 47405px (1.16%) / 57258px (1.40%) | closes | Settings flag; the real row opens the same dialog. |
| 15 | `tone-create` | "Create style" | Styles > Add style | [dark](../assets/437-runtime-audit/dialogs/tone-create-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tone-create-light.webp) | 47378px (1.16%) / 57265px (1.40%) | closes | `toneEditor.mode` is create. |
| 16 | `tool-permission` | "run_terminal" | A live chat tool request | [dark](../assets/437-runtime-audit/dialogs/tool-permission-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tool-permission-light.webp) | 341907px (8.35%) / 299844px (7.32%) | inline | An inline chat bubble, not a dialog. Deny, Allow and Always allow. |

`AppKeybindingsDialog` is the same `Text insertion options` dialog as
`dictation-insertion`; the App keybindings row is a second trigger, not a new
overlay, and its base and head frames are identical to `dictation-insertion`.

## State-gated surfaces, round four (15)

The earlier rounds left five classes without a per-instance frame: provider model
pickers, connected-app style menus, onboarding tips, nested multi-device dialogs and
destructive confirmations. This round drives fifteen surfaces at head `fbf40e07`,
scenario Populated, 1280 by 900 and device pixel ratio 2, in dark and light. Five
capture drivers open state the seeded preview cannot reach (`styling-app`,
`openrouter-picker`, `multi-device`, `tone-editor-custom`, `styling-view-tone`); the
menus and confirmations open by clicking the control the product ships.

The parent frame is the before for each nested surface: `multidevice-dark` before the
nested dialogs, `app-styling-dark` before the style menus, and
`openrouter-picker-dark` before the catalog. These frames are head only. The base
worktree does not carry the drivers, so this round has no changed-pixel column.

| # | id | accessible name | trigger in the product | dark | light | Escape | note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `tip-generative-provider` | "Add an AI provider for polishing" | Settings > AI and models, text-generation tip | [dark](../assets/437-runtime-audit/dialogs/tip-generative-provider-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tip-generative-provider-light.webp) | not modal | Card bottom-right with the pattern image, body and a Dismiss X. The `data-tip-card` frame carries `aria-labelledby` pointing at the title. |
| 2 | `tip-writing-styles` | "Teach mausVoice how you write" | Styles page, first visit | [dark](../assets/437-runtime-audit/dialogs/tip-writing-styles-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tip-writing-styles-light.webp) | not modal | Sits over the manual style list. The page behind stays interactive. |
| 3 | `tip-assistant-mode` | "Talk to the assistant" | Chats page, first visit | [dark](../assets/437-runtime-audit/dialogs/tip-assistant-mode-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tip-assistant-mode-light.webp) | not modal | Same frame shape and dismiss control as the other tips. |
| 4 | `tip-review-before-insert` | "Review before it inserts" | History page, first visit | [dark](../assets/437-runtime-audit/dialogs/tip-review-before-insert-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tip-review-before-insert-light.webp) | not modal | Renders beside the transcript list. |
| 5 | `tip-update-channel` | "Try beta builds early" | Settings > System, update channel tip | [dark](../assets/437-runtime-audit/dialogs/tip-update-channel-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tip-update-channel-light.webp) | not modal | Anchored to the update channel row. |
| 6 | `multidevice-pair` | "Add trusted device" | Multi-device > Add device | [dark](../assets/437-runtime-audit/dialogs/multidevice-pair-dark.webp) | [light](../assets/437-runtime-audit/dialogs/multidevice-pair-light.webp) | closes nested only | Layers over the Multi-device dialog. Escape leaves the parent open (one dialog remains). Device name, Device ID, Receiver device, platform, Receiver address and Shared secret. |
| 7 | `multidevice-import` | "Import pairing invite" | Multi-device > Import invite | [dark](../assets/437-runtime-audit/dialogs/multidevice-import-dark.webp) | [light](../assets/437-runtime-audit/dialogs/multidevice-import-light.webp) | closes nested only | Layers over the Multi-device dialog and leaves the parent open on Escape. |
| 8 | `app-styling-default-menu` | "Default style" select | Styles > Default style | [dark](../assets/437-runtime-audit/dialogs/app-styling-default-menu-dark.webp) | [light](../assets/437-runtime-audit/dialogs/app-styling-default-menu-light.webp) | closes | Lists meeting notes, Polished, Verbatim, Email, Chat, Formal, Prompt, Bullets and the local styles. |
| 9 | `app-styling-row-menu` | Notion row style select | Styles > connected app row | [dark](../assets/437-runtime-audit/dialogs/app-styling-row-menu-dark.webp) | [light](../assets/437-runtime-audit/dialogs/app-styling-row-menu-light.webp) | closes | Same option set as the default select, anchored to the Notion row. The Slack row renders Chat. |
| 10 | `tone-management-menu` | "Manage styles" | Styles > pencil beside a select | [dark](../assets/437-runtime-audit/dialogs/tone-management-menu-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tone-management-menu-light.webp) | closes | Menu holds New style and a Meeting notes entry. Three triggers render on the connected-app page. |
| 11 | `styling-view-tone` | "Meeting notes" | Styles > a custom style | [dark](../assets/437-runtime-audit/dialogs/styling-view-tone-dark.webp) | [light](../assets/437-runtime-audit/dialogs/styling-view-tone-light.webp) | closes | Dialog shows the style prompt, an Edit control and Close. |
| 12 | `tone-delete-confirm` | "Delete style" | Edit style > Delete | [dark](../assets/437-runtime-audit/dialogs/tone-delete-confirm-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tone-delete-confirm-light.webp) | closes nested only | Layers over Edit style. Cancel and a red Delete. Escape leaves the editor open (one dialog remains). |
| 13 | `tone-discard-confirm` | "Discard changes?" | Edit style > change a field > Cancel | [dark](../assets/437-runtime-audit/dialogs/tone-discard-confirm-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tone-discard-confirm-light.webp) | not pressed | Names the loss and offers Cancel and Discard. |
| 14 | `tone-create-discard` | "Discard changes?" | Create style > type a name > Cancel | [dark](../assets/437-runtime-audit/dialogs/tone-create-discard-dark.webp) | [light](../assets/437-runtime-audit/dialogs/tone-create-discard-light.webp) | not pressed | Same shared confirmation as the edit path, over the Define step. |
| 15 | `openrouter-picker-open` | "AI post processing" > "Post-processing model" | Settings > AI and models > AI post processing > OpenRouter key > Model | [dark](../assets/437-runtime-audit/dialogs/openrouter-picker-open-dark.webp) | [light](../assets/437-runtime-audit/dialogs/openrouter-picker-open-light.webp) | closes catalog | Search field and "All Models (2)" listing OpenAI GPT-4o mini (selected) and Anthropic Claude 3.5 Haiku. The model list comes from the seeded `settings.openRouterModels`; a click selects. |

## Destructive and gate confirmations, round seven (4 of 11)

The round-four reconciliation left eleven surfaces without a per-instance frame:
six confirmations whose open state lives in the page's own `useState`, three
provider model pickers and two onboarding tips. This round drives four of the
confirmations by clicking the controls the product ships, at 1280 by 900 and
device pixel ratio 2, in dark and light. Every run clears the preview storage
first, because the preview persists the local slice and a name edited in an
earlier run makes the discard confirmation unreachable.

| # | id | accessible name | trigger in the product | dark | light | Escape | note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `sys-input-permissions` | "Configure input permissions" | Settings > System > Configure input permissions | [dark](../assets/437-runtime-audit/dialogs/sys-input-permissions-dark.webp) | [light](../assets/437-runtime-audit/dialogs/sys-input-permissions-light.webp) | closes | `SystemSettingsPage` confirm. Continue runs the native permission setup; Cancel and Escape close it. |
| 2 | `update-beta` | "Join the beta channel?" | Settings > System > Update channel > Beta | [dark](../assets/437-runtime-audit/dialogs/update-beta-dark.webp) | [light](../assets/437-runtime-audit/dialogs/update-beta-light.webp) | closes | `UpdateChannelSetting` confirm. Cancel keeps the stable channel, Join beta switches. The update-channel tip card covers the segment until dismissed. |
| 3 | `manual-style-delete` | "Delete style" | Styles > More options for Meeting notes > Delete | [dark](../assets/437-runtime-audit/dialogs/manual-style-delete-dark.webp) | [light](../assets/437-runtime-audit/dialogs/manual-style-delete-light.webp) | closes | `ManualStylingRow` confirm. The manual layout needs a custom style in `user.activeToneIds`, so the capture seeds it through `previewDialog=styling-manual`. Delete is the danger action and Cancel keeps the style. |
| 4 | `profile-discard` | "Discard changes?" | Dashboard > Edit profile > change the name > Cancel | [dark](../assets/437-runtime-audit/dialogs/profile-discard-dark.webp) | [light](../assets/437-runtime-audit/dialogs/profile-discard-light.webp) | closes the confirmation, the profile dialog stays | `ProfileDialog` confirm. The dirty check compares the name field against the saved name, so the run types one character and then presses Cancel. |

Seven surfaces remain, with the condition each one needs. These are measurements
from driving the preview, not assumptions:

- `LocalStyleProfilesSettings` delete confirm. It mounts inside the AI post
  processing dialog only when that mode is local, and the seeded settings show
  the local engine row without the profile list, so it needs a configured local
  engine as well as a saved profile.
- `PrivacyDataSettingsPage` ElevenLabs keyterms confirm. The row is provider and
  platform gated, so it does not render on the preview platform.
- `OllamaModelPicker`, `OpenAICompatibleModelPicker`, `GenericModelPicker`. The
  pickers fetch their model list from a live endpoint through `OllamaRepo`, and
  the preview has no stub for those routes.
- `VoiceTypingTipCard` needs a sustained typing session and the onboarding
  `TutorialForm` needs the tutorial step, which the preview flow reaches only by
  advancing every earlier step through backend actions.

## Model pickers and onboarding tips, round eight (5 of 5 reachable, 2 blocked)

The round-seven reconciliation left seven surfaces without a frame. This round
closes five of them and records the measured condition for the two that stay
closed, at 1280 by 900 and device pixel ratio 2, in dark and light. Each run
clears preview storage first.

Two changes to the preview made the reachable five drivable. `PreviewRuntime`
now answers `private_http_request` and `openai_compatible_http_request` for
loopback hosts only, with the three catalog shapes the pickers read
(`/api/tags`, `/models`, and the bare health path). Before that, `secureFetch`
sent every loopback probe to a command the preview did not implement, so the
pickers stayed on their spinner and both local pickers rendered nothing. The
opener set gained `ollama-model-picker`, `openai-compatible-picker`,
`voice-typing-tip`, `onboarding-tutorial` and `elevenlabs-keyterms`.

| # | id | accessible name | trigger in the product | dark | light | Escape | note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `ollama-model-picker` | "Model" | Settings > AI and models > AI post processing > Ollama key > Model | [dark](../assets/437-runtime-audit/dialogs/ollama-model-picker-dark.webp) | [light](../assets/437-runtime-audit/dialogs/ollama-model-picker-light.webp) | closes | `OllamaModelPicker`. The listbox lists the loopback catalog `llama3.2:3b`, `qwen2.5:7b`, `mistral-small:latest` served by the preview runtime. |
| 2 | `openai-compatible-picker` | "Model" | Settings > AI and models > AI post processing > OpenAI Compatible key > Model | [dark](../assets/437-runtime-audit/dialogs/openai-compatible-picker-dark.webp) | [light](../assets/437-runtime-audit/dialogs/openai-compatible-picker-light.webp) | closes | `OpenAICompatibleModelPicker`. It probes `openai_compatible_http_request`, which the preview now answers for a saved loopback base URL. |
| 3 | `elevenlabs-keyterms-confirm` | "Enable ElevenLabs keyterms?" | Settings > Privacy and data > ElevenLabs keyterms switch | [dark](../assets/437-runtime-audit/dialogs/elevenlabs-keyterms-confirm-dark.webp) | [light](../assets/437-runtime-audit/dialogs/elevenlabs-keyterms-confirm-light.webp) | closes | `PrivacyDataSettingsPage` confirm. The row renders once the transcription provider is ElevenLabs and the key list has loaded. Cancel keeps keyterms off, Confirm writes the preference. |
| 4 | `onboarding-tutorial` | "Try out dictation" | Onboarding, last step | [dark](../assets/437-runtime-audit/dialogs/onboarding-tutorial-dark.webp) | [light](../assets/437-runtime-audit/dialogs/onboarding-tutorial-light.webp) | n/a | `TutorialForm`. The opener sets `onboarding.currentPage` to `tutorial`; the route settles into the step with the sample Notes card and the two-step indicator. |
| 5 | `voice-typing-tip` | "Typing a longer note? You can speak it instead." | Sustained typing in the app | [dark](../assets/437-runtime-audit/dialogs/voice-typing-tip-dark.webp) | [light](../assets/437-runtime-audit/dialogs/voice-typing-tip-light.webp) | dismiss button, not Escape | `TipToaster` rendering `VoiceTypingTipCard`. The detector needs the native eligibility probe to answer `eligible`, which the browser preview cannot produce, so the opener seeds the transient `voiceTypingTipPrompt` state that the detector sets. The card, its buttons and the 10 second "No thanks" reveal are the shipped surface. |

## Last two surfaces, round nine (2 of 2)

The two surfaces round eight recorded as closed are now driven. Both reasons round
six gave were partly wrong, and driving them is what showed it.

| # | id | accessible name | trigger in the product | dark | light | Escape | note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `local-profile-delete` | "Delete profile" | Settings > AI and models > AI post processing > Local > Style to tune > Standup notes > Delete profile | [dark](../assets/437-runtime-audit/dialogs/local-profile-delete-dark.webp) | [light](../assets/437-runtime-audit/dialogs/local-profile-delete-light.webp) | closes the confirmation, the post-processing dialog stays | `LocalStyleProfilesSettings` confirm. The preview seeds the profile through `user_preferences_set` and the store slice, so the style selector lists "Standup notes"; the run selects it and presses Delete profile. A compact frame at 480 by 680 shows the same confirmation with the dialog at full bleed: [compact](../assets/437-runtime-audit/dialogs/local-profile-delete-compact-dark.webp). |
| 2 | `generic-model-picker` | "Post-processing model" | Settings > AI and models > AI post processing > Azure OpenAI key > Post-processing model | [dark](../assets/437-runtime-audit/dialogs/generic-model-picker-dark.webp) | [light](../assets/437-runtime-audit/dialogs/generic-model-picker-light.webp) | closes the list, the dialog stays | `GenericModelPicker` behind `PriceSection`. The Azure key form probes its saved base URL through `private_http_request` at `/openai/models`, so the picker reads a loopback catalog rather than provider traffic. The preview answers that path with Azure deployment names, `gpt-4o-mini`, `gpt-4.1-mini` and `o4-mini`, which is what the frame shows. |

What round eight got wrong, and the measurement that settled it:

- The local style list is not rehydrated from preferences after the opener runs
  and dropped. `user_preferences_set` on the preview runtime accepts the seeded
  profile, and `persistUserPreferences` writes it through the same command, so a
  seeded row survives the hydration that follows. The earlier attempt failed
  because it wrote the slice before boot and never confirmed the row; the opener
  now reads the row back and repeats the write until it lands.
- `GenericModelPicker` does not need an HTTPS provider catalog. It renders from
  whatever catalog its provider repo returns, and the Azure entry returns the
  loopback `/openai/models` answer. Only a provider whose base URL is HTTPS stays
  unreachable, and that is by design.

Both frames come from the same run: preview server on 1420, `previewDialog`
opener, 1280 by 900, device pixel ratio 2, reduced motion, dark and light, with
preview storage cleared first.

## What the captures show

- Every dialog, menu and listbox at head exposes an accessible name. The base had no
  name on three listboxes (Dictation language, Pill position modifier and Loading
  indicator) and on the chats conversation context menu. The head mirrors the
  trigger's `aria-label` onto the portalled surface, so the listbox and the context
  menu carry the trigger's name.
- Three dashboard tip controls are new at head. The base dashboard has no More
  information control beside those rows.
- Escape closes every dialog, menu and listbox and returns focus to the trigger.
  Hover tooltips close on pointer leave, not on Escape.
- The same families are reached from more than one route: Transcription Details and
  Retranscribe from the dashboard and History, AI post processing from the Off row
  and Add API key, Options from the dashboard and History rows, and the Style
  more-options menu from three style rows.
- `Check now` opens no overlay. The preview mock answers with a status:
  "Could not check for updates. Check your connection and try again."
- `Sign out` and dictionary delete open no overlay. They show a snackbar. Dictionary
  delete has no confirm dialog.
- `Terms & conditions` is a status page, not a dialog. It is excluded from the
  overlay table even though the scanner counts it.
- The five onboarding tips render at head with `dismissedTipIds` empty. Each `data-tip-card`
  frame exposes its title through `aria-labelledby`, and each carries a Dismiss control.
- The nested multi-device dialogs and the two style confirmations layer over their
  parent surface. Escape closes the top layer and leaves the parent open.
- The OpenRouter catalog renders from the seeded model list rather than a provider
  request. It is the one provider picker reachable without a network endpoint; the
  Ollama and OpenAI-compatible pickers fetch their endpoint from the renderer.

## Accessibility tree evidence

CDP `Accessibility.getFullAXTree` at head, dark. Names come from `aria-labelledby`
or `aria-label`. Switches expose checked state, sliders expose names, and menus
expose menuitems.

| Instance | Key nodes |
| --- | --- |
| `theme-menu` | menu "Theme settings" |
| `profile-dialog` | dialog "Edit profile" |
| `account-delete` | dialog "Delete account" |
| `account-clear-data` | dialog "Clear local data" |
| `dictation-microphone` | dialog "Microphone settings"; slider "Audio kept before the press"; combobox "Microphone"; switch "Keep the microphone ready" off |
| `dictation-audio` | dialog "Audio"; slider "Pill click volume"; slider "Dim audio while dictating"; switch "Interaction feedback" on |
| `dictation-voice` | dialog "Voice activation"; switch "Hands-free voice activation" on; combobox "Voice activation sensitivity"; switch "Show a visual cue" on |
| `dictation-insertion` | dialog "Text insertion options"; combobox "Default insertion method"; combobox "Default paste binding"; combobox "Insertion method for Notion" |
| `privacy-multidevice` | dialog "Multi-device"; switch "Receive transcript from another de" off; switch "Start receiver automatically" off; switch "Send transcript to another device" off |
| `privacy-backup` | dialog "Create a backup"; switch "Include downloaded models" on |
| `system-diagnostics` | dialog "Diagnostics" |
| `system-permissions` | dialog "Configure input permissions" |
| `ai-transcription` | dialog "AI transcription Close"; combobox "Processing device"; combobox "Transcription model" |
| `history-options` | menu "Options"; menuitem "Export"; menuitem "Transcription Details"; menuitem "Delete" |
| `history-details` | dialog "Transcription Details" |
| `dictionary-add` | dialog "Add term"; switch "Replacement" off |
| `dictionary-context` | menu "Context menu"; menuitem "Cut Ctrl+X" disabled; menuitem "Copy Ctrl+C" disabled; menuitem "Paste Ctrl+V" |
| `styles-more` | menu "More options for Polished"; menuitem "View full prompt"; menuitem "Deselect style" |
| `styles-add` | menu "Add Style"; menuitem "Edit style: Meeting notes"; menuitem "New style" |
| `chats-conversation` | menu "Context menu"; menuitem "Delete conversation" |

`system-terms` is a status-only trigger, so it is not in the table. Its tree is the
System page, not an overlay. The expanded instances have their key nodes in the table
above.

Three naming defects are visible in the tree and are recorded, not fixed in this
round:

- The Audio dialog exposes two buttons named Close.
- The AI transcription dialog name reads "AI transcription Close" because the close
  button sits inside the labelledby target.
- The Edit profile dialog exposes both "Change photo" and "Change profile photo".

A screen reader would still reach a working control in each case. A real screen
reader was not run. `orca` and `espeak-ng` were absent, and the accessibility tree is
evidence of names, roles and states, not speech output.

## Scaling at 150 and 200 percent

Measured paper size at a 1024 by 760 physical window. `fit` means the paper's box is
inside the logical viewport. `scroll` means the paper scrolls internally.

| Instance | 150 percent | 200 percent |
| --- | --- | --- |
| `account-delete` | 600x382 fit | 448x316 fit |
| `dictation-audio` | 444x443 fit | 444x316 fit |
| `dictionary-add` | 444x397 fit | 444x316 fit |
| `system-diagnostics` | 444x443 fit | 444x316 fit |
| `ai-assistant` | 600x443 fit | 448x316 fit |
| `shortcuts-hotkeys` | 600x443 fit | 448x316 fit |
| `privacy-restore` | 600x443 fit | 448x316 fit |
| `transcriptions-import` | 444x265 fit | 444x265 fit |
| `styling-more-email` | 167x121 fit | 167x121 fit |
| `dictation-language` | 176x400 fit scroll | 176x284 fit scroll |

![Dictation language at 200 percent](../assets/437-runtime-audit/scaling/dictation-language-2x.webp)

![Delete account at 200 percent](../assets/437-runtime-audit/scaling/account-delete-2x.webp)

All ten fit at both scales. The Dictation language menu is capped at 400px at 150
percent and 284px at 200 percent and scrolls, so the 100 plus options never run past
the window. This is browser logical scaling, not a packaged WebView with `GDK_SCALE`
or Windows DPI. The packaged path is the remaining gap.

## Scanner false negatives found by driving the app

Three audited owners are absent from the 169-site scan:

- `apps/desktop/src/components/settings/ClearLocalDataDialog.tsx`
- `apps/desktop/src/components/settings/CreateBackupDialog.tsx`
- `apps/desktop/src/components/dictionary/DictionaryRow.tsx`

The scan also cannot see the theme, History options and Styles menus as separate
instances, because they resolve through wrappers. A candidate count is a lower
bound, not an inventory.

## Candidate reconciliation

84 unique instances in 85 rows now have runtime evidence across the seven capture rounds. Every
surface the scanner discovered resolves to one of them, to a file that renders no
overlay of its own, or to the one Windows-only caption tooltip recorded under remaining
gaps with the reason no frame exists. The table below is the file-level reconciliation for all 85
candidate files. Each row names the driven instance that renders the file's sites,
or the code fact that makes the site a wrapper with no surface of its own.

A wrapper row is not a claim that the file was inspected in isolation. It is the
statement that the file has no runtime state a frame could show: `ConfirmDialog`
is the dialog element, and the dialogs it draws are `profile-discard`,
`tone-delete-confirm`, `local-profile-delete` and the rest, which are framed. The
same holds for the popover, tooltip, section and hook wrappers, and for the
`PartyPopper` and `ActivityHeatmap` rows, which are not overlays at all.

<details><summary>All 85 candidate files</summary>

| File | Sites | Class | Rendered by |
| --- | --- | --- | --- |
| `components/chats/ConversationListItem.tsx` | `MenuPopoverBuilder:171` | menu or tip caller | `chats-conversation` (the row menu on the Chats page) |
| `components/common/ConditionalTooltip.tsx` | `Tooltip:17` | shared primitive | wrapper with no surface of its own; mounted by `SettingSummaryRow` on the dashboard cards |
| `components/common/ConfirmDialog.tsx` | `Dialog:319` | shared primitive | the shared confirmation behind `profile-discard`, `tone-delete-confirm`, `tone-discard-confirm`, `tone-create-discard`, `update-beta`, `sys-input-permissions`, `elevenlabs-keyterms-confirm`, `manual-style-delete` and `local-profile-delete` |
| `components/common/MenuPopover.tsx` | `Popover:156`, `Popover:301`, `MenuPopover:451` | shared primitive | the popover behind `theme-menu`, `history-options`, `styles-more`, `dashboard-options`, `app-styling-default-menu` and `tone-management-menu` |
| `components/common/OverflowTypography.tsx` | `Tooltip:79` | shared primitive | wrapper with no surface of its own; mounted by `ListTile` and `ChatMessageParts` |
| `components/common/Section.tsx` | `Tooltip:77` | shared primitive | collapsible section header with no surface of its own; mounted by `AIAgentModeDialog`, `CreateBackupDialog` and `MultiDeviceDialog` (`agent-mode`, `privacy-backup`, `privacy-multidevice`) |
| `components/common/StatusTooltip.tsx` | `Tooltip:16` | shared primitive | wrapper with no surface of its own; mounted by `DictionaryRowActions`, `StylingDialog` and `ManualStylingRow` (`dictionary-context`, `styling-view-tone`, `manual-style-delete`) |
| `components/common/ToolParamsTooltip.tsx` | `Popover:63` | shared primitive | the parameter popover inside the permission bubble; instance `tool-permission` |
| `components/common/ToolPermissionPrompt.tsx` | `ToolParamsTooltip:111` | shared primitive | the inline permission bubble; instance `tool-permission` |
| `components/common/useContextMenu.tsx` | `ContextMenu:388` | shared primitive | the hook that renders `ContextMenu`; instances `dictionary-context`, `history-options` and `chats-conversation` |
| `components/dashboard/DashboardPage.tsx` | `FeatureReleaseDialog:48`, `PermissionsDialog:49`, `TranscriptionDetailsDialog:50`, `TipToaster:51`, `DashboardMenu:66` | dialog caller | the caller of `feature-release`, `system-permissions`, `history-details` and the dashboard tips |
| `components/dashboard/FeatureReleaseDialog.tsx` | `Dialog:380` | dialog owner | `feature-release` |
| `components/dashboard/PermissionsDialog.tsx` | `Dialog:322` | dialog owner | `system-permissions` |
| `components/dictionary/AddTermDialog.tsx` | `ConfirmDialog:495`, `Dialog:657` | shared primitive | `dictionary-add`, including its nested confirmation in the same frame |
| `components/dictionary/DictionaryPage.tsx` | `AddTermDialog:236` | dialog caller | the caller of `dictionary-add` |
| `components/dictionary/DictionaryRowActions.tsx` | `StatusTooltip:24` | shared primitive | `dictionary-context` |
| `components/home/ActivityHeatmap.tsx` | `Tooltip:656`, `HeatmapTooltip:735` | other candidate | not an overlay; the overlapping popup was replaced by an inline detail surface |
| `components/home/GettingStartedList.tsx` | `Tooltip:62` | tooltip caller | section header tooltip with no surface of its own; the checklist is covered by the shared tooltip rules and `theme-overlay-surfaces.test.ts` |
| `components/home/HomeAnalyticsGrid.tsx` | `Tooltip:165` | tooltip caller | not an overlay; the heatmap detail is inline text, not a popup |
| `components/microphone/MicrophoneSelector.tsx` | `Select:203` | form control | the microphone select inside `dictation-microphone` and `dictation-audio` |
| `components/onboarding/PersonalCredentialsForm.tsx` | `ConfirmDialog:192` | shared primitive | the onboarding credentials confirmation; the flow is the sign-in step, with no separate overlay |
| `components/onboarding/SignInAccountStep.tsx` | `Dialog:112`, `ConfirmDialog:132` | shared primitive | the onboarding sign-in step; its confirmation is the shared `ConfirmDialog` |
| `components/onboarding/TipToaster.tsx` | `VoiceTypingTipCard:207`, `TipCard:223`, `VoiceTypingTipCard:308` | menu or tip caller | `voice-typing-tip`, plus the dashboard tips `dashboard-tip-apps`, `dashboard-tip-style` and `dashboard-tip-dictionary` |
| `components/onboarding/TutorialForm.tsx` | `BouncyTooltip:206`, `BouncyTooltip:220` | tooltip caller | `onboarding-tutorial` |
| `components/root/AppWithLoading.tsx` | `ElevationDeclinedDialog:148`, `ClearLocalDataDialog:151`, `UpdateDialog:156` | dialog caller | the caller of `elevation-declined`, `update` and `changelog` |
| `components/root/ChangelogDialog.tsx` | `Dialog:297` | dialog owner | `changelog` |
| `components/root/ElevationDeclinedDialog.tsx` | `Dialog:43` | dialog owner | `elevation-declined` |
| `components/root/GpuMigrationDialog.tsx` | `Dialog:35` | dialog owner | `gpu-migration` |
| `components/root/Header.tsx` | `GpuMigrationDialog:179` | dialog caller | the caller of `gpu-migration`, `profile-dialog` and `dashboard-options` |
| `components/root/RootDialogs.tsx` | `RetranscribeDialog:23`, `ToneEditorDialog:24`, `AITranscriptionDialog:25`, `AIPostProcessingDialog:26`, `AIAgentModeDialog:27`, `ProfileDialog:28`, `MicrophoneDialog:29`, `AudioDialog:30`, `ShortcutsDialog:31`, `CreateBackupDialog:32`, `RestoreBackupDialog:33`, `DeleteAccountDialog:34`, `ChangePasswordDialog:35`, `MultiDeviceDialog:36`, `DictationLanguageDialog:37`, `StyleHotkeysDialog:38`, `AppKeybindingsDialog:39`, `DiagnosticsDialog:40` | dialog caller | the mount for every settings dialog framed in this record, from `shortcuts` to `system-diagnostics` |
| `components/root/SenderReceiverChip.tsx` | `Tooltip:35` | tooltip caller | a header chip tooltip with no surface of its own; covered by the shared tooltip rules |
| `components/root/ThemeModeToggle.tsx` | `Menu:226` | menu or tip caller | `theme-menu` |
| `components/root/TitleBar.tsx` | `Tooltip:520` | tooltip caller | the maximize cell's label, which only the Windows caption overlay opens; recorded under remaining gaps |
| `components/root/UpdateDialog.tsx` | `Dialog:346`, `ChangelogDialog:474` | dialog owner | `update`, and the caller of `changelog` |
| `components/settings/AIAgentModeDialog.tsx` | `Dialog:136`, `Dialog:304` | dialog owner | `agent-mode`, with the assistant row in `ai-assistant` |
| `components/settings/AIPostProcessingDialog.tsx` | `Dialog:136` | dialog owner | `ai-postprocessing`, `ollama-model-picker`, `openai-compatible-picker`, `generic-model-picker` and `local-profile-delete` |
| `components/settings/AITranscriptionConfiguration.tsx` | `Select:856`, `Select:906` | form control | the provider rows inside `ai-transcription` |
| `components/settings/AITranscriptionDialog.tsx` | `Dialog:27` | dialog owner | `ai-transcription` |
| `components/settings/ApiKeyList.tsx` | `OpenRouterModelPicker:677`, `OllamaModelPicker:691`, `OpenAICompatibleModelPicker:708`, `GenericModelPicker:722`, `Autocomplete:799`, `Tooltip:882`, `Dialog:1700` | dialog caller | `ai-provider`, and the caller of the model pickers including `generic-model-picker` |
| `components/settings/AppKeybindingsDialog.tsx` | `Dialog:87`, `Select:128`, `Select:210`, `Select:432`, `Select:475` | dialog owner | `dictation-insertion`, the same dialog as the App keybindings row |
| `components/settings/AudioDialog.tsx` | `Dialog:72` | dialog owner | `dictation-audio` |
| `components/settings/BackupDialogShell.tsx` | `Dialog:46` | dialog caller | the shell for `privacy-backup`, `restore-backup` and `account-clear-data` |
| `components/settings/ChangePasswordDialog.tsx` | `Dialog:102` | dialog owner | `change-password` |
| `components/settings/DeleteAccountDialog.tsx` | `Dialog:276` | dialog owner | `account-delete` |
| `components/settings/DiagnosticsDialog.tsx` | `Dialog:212` | dialog owner | `system-diagnostics` |
| `components/settings/DictationLanguageDialog.tsx` | `Select:102`, `Dialog:358` | dialog owner | `dictation-language`, with the multi-language list in `dictation-multiple` |
| `components/settings/FreeSoloModelAutocomplete.tsx` | `Autocomplete:63` | form control | the listbox inside `ollama-model-picker` and `openai-compatible-picker` |
| `components/settings/LocalStyleProfilesSettings.tsx` | `SettingSelect:453`, `SettingSelect:486`, `SettingSelect:665`, `SettingSelect:871`, `SettingSelect:900`, `SettingSelect:942`, `SettingSelect:977`, `SettingSelect:1011`, `SettingSelect:1043`, `ConfirmDialog:1954` | shared primitive | `local-profile-delete`, plus the style selects inside `ai-postprocessing` |
| `components/settings/MicrophoneDialog.tsx` | `Dialog:399` | dialog owner | `dictation-microphone` |
| `components/settings/MultiDeviceDialog.tsx` | `Dialog:342`, `Select:372`, `Select:393`, `Dialog:491`, `Select:1392`, `Dialog:1535`, `PairDeviceDialog:1582`, `ImportInviteDialog:1596` | dialog owner | `privacy-multidevice`, `multidevice-pair` and `multidevice-import` |
| `components/settings/OllamaModelPicker.tsx` | `FreeSoloModelAutocomplete:157` | form control | `ollama-model-picker` |
| `components/settings/OpenAICompatibleModelPicker.tsx` | `FreeSoloModelAutocomplete:249` | form control | `openai-compatible-picker` |
| `components/settings/OpenRouterProviderRouting.tsx` | `Select:152` | form control | the routing select inside `openrouter-picker-open` |
| `components/settings/PillLoadingIndicatorSetting.tsx` | `SettingSelect:137` | form control | `appearance-loading` |
| `components/settings/PillLocateModifierSetting.tsx` | `SettingSelect:95` | form control | `appearance-pill` |
| `components/settings/ProfileDialog.tsx` | `Dialog:307`, `ConfirmDialog:436` | shared primitive | `profile-dialog` and `profile-discard` |
| `components/settings/ProviderFormFields.tsx` | `Tooltip:68` | tooltip caller | the provider fields inside `ai-provider` |
| `components/settings/SettingRowControls.tsx` | `Select:66` | form control | the shared select used by `dictation-language`, `appearance-pill` and the local style rows in `ai-postprocessing` |
| `components/settings/SettingSummaryRow.tsx` | `ConditionalTooltip:218` | shared primitive | the dashboard summary rows whose selects and tooltips appear in `dashboard-options` |
| `components/settings/ShortcutsDialog.tsx` | `Dialog:181` | dialog owner | `shortcuts` |
| `components/settings/StyleHotkeysDialog.tsx` | `Dialog:580` | dialog owner | `style-hotkeys` |
| `components/settings/UpdateChannelSetting.tsx` | `ConfirmDialog:177` | shared primitive | `update-beta`, with the channel segment in `appearance-loading` |
| `components/settings/VoiceActivationSettingsSection.tsx` | `ConfirmDialog:1661`, `SettingSelect:2027`, `Dialog:2227`, `VoiceActivationDialog:2478` | shared primitive | `dictation-voice` |
| `components/settings/pages/AppearanceSettingsPage.tsx` | `PartyPopper:205` | other candidate | `appearance-pill` and `appearance-loading`; `PartyPopper` is a Lucide icon, not an overlay |
| `components/settings/pages/DictationSettingsPage.tsx` | `SettingSelect:323` | form control | `dictation-microphone` and `dictation-voice` |
| `components/settings/pages/PrivacyDataSettingsPage.tsx` | `ConfirmDialog:253` | shared primitive | `elevenlabs-keyterms-confirm`, with the backup rows in `privacy-backup` |
| `components/settings/pages/SystemSettingsPage.tsx` | `ConfirmDialog:273` | shared primitive | `sys-input-permissions`, with the diagnostics row in `system-check` |
| `components/styling/AppStylingLayout.tsx` | `ToneSelect:159` | form control | `app-styling-default-menu` and `app-styling-row-menu` |
| `components/styling/AppStylingRow.tsx` | `ToneSelect:154`, `MenuPopoverBuilder:174` | menu or tip caller | `app-styling-row-menu` |
| `components/styling/ManualAddStyle.tsx` | `MenuPopoverBuilder:146` | menu or tip caller | the add-style menu in `styles-add` |
| `components/styling/ManualStylingRow.tsx` | `ConfirmDialog:220`, `StatusTooltip:259`, `MenuPopoverBuilder:267`, `ToneDeleteDialog:429` | shared primitive | `manual-style-delete`, with the row menu in `styles-more` |
| `components/styling/StylingDialog.tsx` | `Dialog:52`, `StatusTooltip:76`, `Tooltip:85` | shared primitive | `styling-view-tone` |
| `components/styling/StylingPage.tsx` | `StylingDialog:25` | dialog caller | the caller of `styling-view-tone` and `styles-more` |
| `components/tones/ToneCreateDiscard.tsx` | `ConfirmDialog:17` | shared primitive | `tone-create-discard` |
| `components/tones/ToneCreateWizard.tsx` | `Dialog:207` | dialog caller | `tone-create` |
| `components/tones/ToneEditConfirmations.tsx` | `ConfirmDialog:22`, `ConfirmDialog:36` | shared primitive | `tone-delete-confirm` and `tone-discard-confirm` |
| `components/tones/ToneEditForm.tsx` | `Dialog:103` | dialog caller | the form inside `tone-editor` |
| `components/tones/ToneEditorDialog.tsx` | `ToneEditDialog:30` | dialog owner | `tone-editor` and `tone-create` |
| `components/tones/ToneSelect.tsx` | `MenuPopoverBuilder:198`, `Tooltip:204`, `Select:289`, `ToneManagementMenu:318` | tooltip caller | `app-styling-default-menu`, `app-styling-row-menu` and `tone-management-menu` |
| `components/transcriptions/RetranscribeDialog.tsx` | `Dialog:171`, `Select:188`, `Select:220` | dialog owner | `retranscribe` and `transcriptions-retranscribe` |
| `components/transcriptions/TranscriptRow.tsx` | `TranscriptionOptionsMenu:278` | menu or tip caller | the row menu in `history-options` |
| `components/transcriptions/TranscriptionDetailsDialog.tsx` | `Dialog:206` | dialog owner | `history-details` and `dashboard-details` |
| `components/transcriptions/TranscriptionOptionsMenu.tsx` | `Tooltip:706`, `HistoryActionTooltip:766`, `HistoryActionTooltip:815`, `MenuPopoverBuilder:849`, `HistoryActionTooltip:857` | tooltip caller | `history-options`, with the action tooltips in the same frame |
| `components/transcriptions/TranscriptionsPage.tsx` | `Dialog:294`, `Select:351`, `Select:387`, `ImportAudioDialog:520` | dialog caller | `transcriptions-import`, with the details dialog in `history-details` |
| `preview/PreviewRoot.tsx` | `Select:139`, `Tooltip:175`, `ChangelogDialog:231`, `GpuMigrationDialog:236`, `ClearLocalDataDialog:252`, `ElevationDeclinedDialog:253`, `UpdateDialog:254` | dialog caller | preview-only mounts; the shipped instances are framed from the same routes |

</details>

## Native, assistive technology and audio

Measured on this Debian 13 Arena sandbox on 2026-12-26.

- Native crate: `cargo clippy --locked -- -D warnings` passes for
  `apps/desktop/src-tauri` with GTK 3.24.49 and WebKitGTK 4.1 development files
  installed with apt. The two transcription sidecar binaries were stubbed with
  ignored executables because the sidecar is not built here, and clippy does not
  execute them.
- Native WebView, Linux debug: `cargo build --locked` produced a debug binary. It ran
  under Xvfb 1280 by 800 with `WEBKIT_DISABLE_COMPOSITING_MODE=1` and
  `GDK_BACKEND=x11`. The binary loaded the built frontend over the Tauri asset
  protocol and seeded the preview scenario. xdotool clicks opened the Getting
  started tooltip and the Diagnostics dialog, captured in both themes:

  ![Native tooltip, light](../assets/437-runtime-audit/native-tip.webp)

  ![Native Diagnostics dialog, light](../assets/437-runtime-audit/native-diagnostics.webp)

  ![Native tooltip, dark](../assets/437-runtime-audit/native-dark-tip.webp)

  ![Native Diagnostics dialog, dark](../assets/437-runtime-audit/native-dark-diagnostics.webp)

  This is a debug build over `http://localhost` with preview-seeded data.
- Packaged Linux installer: `tauri build --bundles deb` produced
  `mausVoice_0.1.6_amd64.deb` at 28,761,254 bytes. `dpkg -i` installed
  `/usr/bin/mausVoice` and `/usr/lib/mausVoice`; the only missing dependency was
  `libgtk-layer-shell0`, installed with apt. The packaged release binary ran under
  Xvfb and loaded `tauri://localhost/assets/index-BfrImSWT.js`:

  ![Packaged app at 100 percent](../assets/437-runtime-audit/native-packaged-100.webp)

  ![Packaged app at 150 percent text scale](../assets/437-runtime-audit/native-packaged-150.webp)

  ![Packaged app at 200 percent UI scale](../assets/437-runtime-audit/native-packaged-200.webp)

  The 150 percent run set `GDK_DPI_SCALE=1.5`; the 200 percent run set `GDK_SCALE=2`
  on a 2560 by 1600 Xvfb display. The onboarding form, the Continue button and the
  illustration stayed inside the window at both scales.

- Packaged installers from CI run 52007139849 at `897c5895`. All five matrix
  artifacts were downloaded and inspected on this Linux sandbox on 2026-12-26.
  Windows and macOS were not executed; those rows are byte-level checks of what CI
  produced.

  | Target | Artifact | Bytes | SHA-256 | What the bytes show |
  | --- | --- | --- | --- | --- |
  | Linux x64 | `.deb` | 73,079,656 | `dfebab33c2ab93365f58a36522e0fdec6307bbd788438c72d434ed1e21acaca7` | `maus-voice` 0.1.6 amd64, depends on WebKitGTK 4.1 and gtk-layer-shell, ships `mausVoice` and both sidecars, desktop entry runs `mausVoice` |
  | Linux x64 | `.rpm` | 73,081,589 | `3475a29fd289cb911fd0b70a2cc38a9f2c010f1083746e11008a14bc93f21ded` | RPM payload, version 0.1.6 |
  | Linux x64 | AppImage | 128,252,408 | `e10f1ddbd656812f49a3058eb72dbb160caa6d754e9ff162100c0e61bf3e3af9` | extracts to AppRun, `usr/bin/mausVoice` and both sidecars |
  | Windows x64 | `.msi` | 39,485,440 | `ed82439ad540260962811d46d580dfac69ab37a3885a3fed33b163efa6bd77c1` | SummaryInformation `x64;0`, cab entry `Path` is PE machine 0x8664, version resource 0.1.6, no Authenticode |
  | Windows x64 | NSIS `.exe` | 30,147,490 | `5bc329764f01623a54b6d3deab09b6953b61a36a82e9727fed99adac4b7c8eaf` | NSIS 3 Unicode, payload `mausVoice.exe` 59,754,496 bytes, ONNX and sherpa DLLs, pill exe, both sidecars, WebView2 bootstrapper |
  | Windows ARM64 | `.msi` | 38,080,512 | `5022a0f77f19de441d26c78b8014312c58a64966bd313ddd1ef3fe088f674ed5` | SummaryInformation `Arm64;0`, cab entry `Path` is PE machine 0xAA64 |
  | Windows ARM64 | NSIS `.exe` | 28,016,691 | `d8c8a4bf62471c9207ea449cd10419383e7d754ca391a1e50e18ceeaacbfd9d2` | payload `mausVoice.exe` is PE machine 0xAA64 |
  | macOS universal | `.dmg` | 127,850,945 | `126ee0140fcb577cf675da3dd242e9468f7b2990774c68cbb943995523e99778` | UDIF with ZLIB chunks and an HFS volume, `mausVoice.app` `com.mausinc.desktop` 0.1.6, minimum macOS 13.4, fat Mach-O with x86_64 and arm64, microphone and accessibility usage strings |

  The Windows and macOS installers are unsigned. The build workflow says it signs
  nothing, and `release.yml` states there is no OS code signing or notarization. The
  macOS binary carries no `LC_CODE_SIGNATURE` and the bundle has no `_CodeSignature`;
  both PE files have an empty certificate directory. Gatekeeper and SmartScreen will
  warn on first launch until signing exists.
- Packaged AT-SPI: with `NO_AT_BRIDGE=0`, `GTK_MODULES=gail:atk-bridge`, and
  `AT_SPI_BUS_ADDRESS` set to the address from `org.a11y.Bus.GetAddress`, the
  packaged app exposed `application mausVoice > frame mausVoice > document web
  mausVoice > heading "Welcome"`, `entry "First name"`, `entry "Last name"`,
  `button "Continue"`, `image "Illustration"` and `combo box "Theme settings"`.
  Without the explicit bus address the web process registered on a different bus and
  the probe saw only the frame. The bus alignment is a sandbox harness requirement.
- Screen reader, Orca 48.1: Orca started with speech-dispatcher and spoke "Screen
  reader on." and "mausVoice frame". `org.a11y.Status IsEnabled` returned true.
  When the Diagnostics dialog opened, Orca's event manager logged
  `object:children-changed:add for [dialog: 'Diagnostics']` with
  `attributes='tag:div, toolkit:WebKitGTK, computed-role:dialog, xml-roles:dialog'`
  and `[button: ' Download']`. Round eight re-ran this against the packaged AppImage
  with a session bus live before Orca started, and Orca read the whole nested
  confirmation. It spoke `Skip API key setup? dialog Local models use more system
  resources and run slower than API-based models. You can add your keys later in
  Settings.`, then `Skip for now button.` and `Go back button.` as Tab moved focus.
  The earlier `Locus of focus is None` result came from a run with no session bus,
  so no focus event reached the screen reader. The dialog role and names are in the
  AT-SPI tree either way.
- Audio output: PulseAudio 17 runs on a null sink `mvtest` with a remap source
  `mvmic` because `/dev/snd` and a sound card are absent. `spd-say "diagnostics
  dialog test"` produced a 5.0 second WAV with maximum amplitude 0.596 and RMS 0.163
  on `mvtest.monitor`. The packaged app opened `ALSA plug-in [mausVoice]` on sink 1.
  Round eight captured Orca's speech from the packaged AppImage the same way, 10.08
  seconds at peak 32768 and RMS 2853. This is a virtual device, so the app's sound is
  proved as samples rather than heard.
- Audio input: the packaged AppImage captured real audio through cpal, ALSA and
  PulseAudio. The log reads `cpal_impl started on device 'default'`, `using cached
  device 'default' via host Alsa` and `first audio block reached the capture callback
  after 2.026s`. Speech played into a null sink reached the microphone test, where
  the wave changed 5,554 pixels against silence. Two harness steps are required, and
  each fails loudly when missing. The app's `HOME` needs an `~/.asoundrc` that routes
  `pcm.!default` to the pulse plugin, and it needs the PulseAudio cookie. Without the
  cookie the log shows `PulseAudio: Unable to connect: Connection refused` and cpal
  reports `host Alsa did not yield a usable input device`.
- Model download: the packaged AppImage downloaded Whisper Tiny to
  `~/.local/share/com.mausinc.desktop/transcription-models/ggml-tiny.bin`, 77,691,713
  bytes, and the bundled `rust-transcription-cpu` sidecar loaded it, logged as
  `whisper_model_load` lines.
- Input devices: the global hotkey runs through the rdev listener, and this sandbox
  has no `/dev/input` and no `/dev/uinput`. `xdotool` XTest chords left the hotkey
  screen unlit and wrote no recording line, so dictation inside the app could not be
  driven here. The pill overlay draws against black because no compositor runs.
- Native drivers: `tauri-driver`, `WebKitWebDriver` and `chromedriver` were absent,
  so the WebDriver suite was not run.

The Audio dialog's controls, states and names are audited. Output is proved as
samples on a virtual device and input is proved as a live capture stream from a
virtual source, with the packaged app loading a downloaded model. This sandbox has
no physical speaker, sound card or microphone.

## Settings panes in the packaged app (8)

The packaged run then drove the dashboard's settings panes in the same AppImage,
`/tmp/appimg/squashfs-root/usr/bin/mausVoice`, on Xvfb `:79` at 1500 by 1100 with
PulseAudio running. Each pane is reached by pressing its entry in the
`Settings sections` article, which the runtime exposes as a form named after the
pane. The frames are in `docs/assets/437-runtime-audit/settings/`, dark and light
per pane. Each capture was checked against the pane background pixel before it was
kept, so a frame taken while the theme had not switched was discarded. The sampled
values are 12 to 40 grey in dark except one 146 on a toggle track, and above 230 in
light except one 168 on a toggle track.

| Pane | Controls the runtime exposes | Frames |
| --- | --- | --- |
| Overview | 5 shortcut buttons (Hold to dictate with Ctrl L + Alt L + Space, Cancel transcription with Escape, Add to dictionary Not set, Previous writing style, Next writing style), 3 model buttons (AI transcription Whisper Tiny, AI post processing Off, Assistant mode Off), and 2 navigation links that the tree does not expose | [dark](../assets/437-runtime-audit/settings/dark-overview.webp), [light](../assets/437-runtime-audit/settings/light-overview.webp) |
| Dictation | Microphone, Audio, Hands-free voice activation with Configure, Dictation language combo, Multiple languages, toggle buttons Spoken commands, Silence hallucination filter, Switch style while dictating, Real-time output, Review before insert and Voice typing tip, Text insertion options, and the Dictation limit and Hands-free output delay number fields | [dark](../assets/437-runtime-audit/settings/dark-dictation.webp), [light](../assets/437-runtime-audit/settings/light-dictation.webp) |
| AI and models | On this computer, Off, Assistant mode marked Beta, Styling mode tabs Based on app and Manual, Automatic style loading, Dismiss tip, Add API key | [dark](../assets/437-runtime-audit/settings/dark-ai-and-models.webp), [light](../assets/437-runtime-audit/settings/light-ai-and-models.webp) |
| Shortcuts | Hotkey shortcuts, Style hotkeys | [dark](../assets/437-runtime-audit/settings/dark-shortcuts.webp), [light](../assets/437-runtime-audit/settings/light-shortcuts.webp) |
| Appearance | Dictation pill visibility tabs Persistent, While active and Hidden, Pill position modifier combo reading Disabled, Loading indicator combo, Reset pill position monitor tabs Current monitor and Cursor monitor, Show menu bar icon, Streak celebrations | [dark](../assets/437-runtime-audit/settings/dark-appearance.webp), [light](../assets/437-runtime-audit/settings/light-appearance.webp) |
| Privacy and data | Incognito mode, Preserve audio on failure, Auto-learn dictionary, Create a backup, Restore from a backup, Multi-device | [dark](../assets/437-runtime-audit/settings/dark-privacy-and-data.webp), [light](../assets/437-runtime-audit/settings/light-privacy-and-data.webp) |
| System | Start on system startup, Start minimized, Configure input permissions, Check now, Automatically show updates, Update channel tabs Stable and Beta, Diagnostics, Terms and conditions, Dismiss tip, and the beta tip card | [dark](../assets/437-runtime-audit/settings/dark-system.webp), [light](../assets/437-runtime-audit/settings/light-system.webp) |
| Account | Name with Edit, Sign out, Clear local data with Clear data, Delete account with Delete | [dark](../assets/437-runtime-audit/settings/dark-account.webp), [light](../assets/437-runtime-audit/settings/light-account.webp) |

Six results that the frames and the tree record:

- The pane name is exposed twice. The nav entry is a form named `Dictation`, and the
  pane heading is a document frame named `Dictation`, so a screen reader moving by
  form control hears the section name and then the heading again. The same pattern
  holds on all eight panes.
- The two number fields are exposed as `embedded` with no usable semantics, and the
  steppers visible in the frame are not exposed at all. Each node carries the label as
  its name, the digits as its text, one action named `activate`, and no
  `EditableText` and no `Value` interface, so it advertises no role, no range and no
  way to step. The rendered control is a number input with up and down chevrons and a
  unit suffix, `min` for Dictation limit and `sec` for Hands-free output delay, and
  none of that reaches assistive technology.
- The Account profile row exposes a name built from every truncated variant the
  window produced while it was resized, `Ada Lovelace Lovelace Lovelac Lovela Lovel
  Love Lov Lo L`, while the rendered row shows one ellipsized line. This profile was
  typed and resized by the harness, so the finding is recorded as the measured
  accessible name rather than as a fresh-profile defect.
- The `tip-update-channel` card, "Try beta builds early", stays on screen over the
  System pane for minutes, covers the Support row, and survives alt+T. It is a
  persistent card with a close control, not a toast that clears itself, and its frame
  here is the packaged-app instance of the tip the preview round already captured.
- The Dictation limit field validates on blur and the error is visual only. Typing
  `-5` left the value in place, drew a red border and printed `Enter a whole number of
  minutes from 0 to 35,791. The value was not saved.` under the row. Typing `36000`
  printed the same message, and typing `0` cleared it, which matches the helper text
  `Use 0 for no limit`. Frames are
  [dark](../assets/437-runtime-audit/settings/dictation-limit-invalid-dark.webp),
  [light](../assets/437-runtime-audit/settings/dictation-limit-invalid-light.webp)
  and [light, accepted zero](../assets/437-runtime-audit/settings/dictation-limit-zero-light.webp).
  A full tree dump taken while the red state was on screen held 66 nodes, and neither
  the message nor that row's helper text appeared in any of them. A screen reader user
  gets no error and no description, and the red border is the only cue.
- The Overview pane shows "All shortcuts" and "Manage models" as actions, and neither
  name appears anywhere in the AT-SPI tree. Clicking the text at 912,260 and 1415,260
  opened the Shortcuts pane and the AI and models pane, so both links work with a
  pointer, and a screen reader or keyboard user has no way to reach either one. This
  is the first defect the audit found that is not a naming or evidence gap, and it is
  recorded rather than fixed here because it changes Overview code that this pull
  request does not touch.

## Settings dialogs opened from the panes (16)

The table carries 17 rows for the sixteen dialogs, because voice activation has a
second row for its expanded phrase state. The same packaged run then pressed the row
that opens each dialog, captured the frame, and read the AT-SPI tree while the dialog
was on screen. Every frame from the packaged run is a root capture of a window at
0,0 at 1500 by 1100, checked by trimming the
frame against black before it was kept. The ten light frames taken later on the
simulated desktop are the exception and are described below. Four frames from the first pass failed that check
because the window sat at 729,450 at 772 by 651, and were captured again. The window
drifted to 730,450 at full size once more later in the run, which put a capture
outside the crop, so the window was moved back to 0,0 with `xdotool windowmove`
before every later capture. Where two
frames of one dialog came out identical, the pair was compared with
`compare -metric AE` and the duplicate deleted rather than kept as evidence of a
state that never appeared.

Light coverage was completed on the simulated desktop rather than the packaged
window. `VITE_FLAVOR=preview` served the app on port 1420, which mounts the real
components against the fake bridge, and each dialog was opened from its own pane by
clicking the row that opens it: `Hands-free voice activation` then `Configure`,
`Start phrase` for the expanded row, `Keyboard shortcuts`, `Style hotkeys`,
`Multi-device` then `Import invite`, `Configure input permissions` on the System
pane, `Create a backup` and `Restore from a backup`. `Audio` and `Assistant mode`
come from the `audio` and `agent-mode` openers. Frames were taken with
`Emulation.setDeviceMetricsOverride` at 1280 by 860 with `deviceScaleFactor: 2` and
`Page.captureScreenshot` in `webp` at quality 90, after the document reported
`colorScheme: light` and the dialog was on screen. The `create-backup` and `audio`
openers in `src/preview/dialog-capture.ts` were added for these passes;
`agent-mode` was already in the file. Nine of the ten frames
show a state their dark frame also shows, down to the toggle and slider values: the
Audio frame carries `Interaction feedback` off, `Pill click volume` at 0.35 and
`Dim audio while dictating` at 1.0, and the Assistant mode frame carries the tab on
`Off`, both toggles off and `Done`. The tenth, Create a backup, shows the first step,
because its later steps run against a file the preview does not have. Restore from a
backup shows the step its dark `restore-backup-dark.webp` frame shows, the empty
first step.

| Dialog | Controls the runtime exposes | Frames |
| --- | --- | --- |
| Microphone settings | combo `Microphone`, `Refresh devices`, toggles `Keep the microphone ready` and `Stay ready after a dictation`, slider `Audio kept before the press` at 0.5, `Record` which becomes `Finish` while capturing, `Play` disabled until a clip exists, `Close`, `Save changes` disabled with no pending change | [idle](../assets/437-runtime-audit/settings/native-microphone-dark.webp), [recording](../assets/437-runtime-audit/settings/native-microphone-recording-dark.webp), [recorded](../assets/437-runtime-audit/settings/native-microphone-recorded-dark.webp), [playing](../assets/437-runtime-audit/settings/native-microphone-playing-dark.webp), [tone](../assets/437-runtime-audit/settings/native-microphone-tone-dark.webp), [light](../assets/437-runtime-audit/settings/light-microphone.webp) |
| Audio | toggle `Interaction feedback`, sliders `Pill click volume` at 0.35 and `Dim audio while dictating` at 1.0, two `Close` controls, one in the header and one in the footer | [dark](../assets/437-runtime-audit/settings/native-audio-dark.webp), [light](../assets/437-runtime-audit/settings/light-audio.webp) |
| Voice activation | rows `Start phrase` ("Hey Maus") and `Stop phrase` ("Stop listening"), toggles `Hands-free voice activation` and `Keep recordings on this device`, `Done` | [dark](../assets/437-runtime-audit/settings/native-handsfree-configure-dark.webp), [light](../assets/437-runtime-audit/settings/light-voice-activation.webp) |
| Voice activation, phrase expanded | entry `Start phrase`, `Test`, `Record phrase` | [dark](../assets/437-runtime-audit/settings/native-voice-activation-phrase-dark.webp), [light](../assets/437-runtime-audit/settings/light-voice-activation-phrase.webp) |
| Text insertion options | combos `Default insertion method` reading `Paste (clipboard)` and `Default paste binding` reading `Default (Shift+Insert)`, empty state "No apps registered yet. Start dictating in an app and it will appear here.", `Close` | [dark](../assets/437-runtime-audit/settings/native-text-insertion-dark.webp), [method menu](../assets/437-runtime-audit/settings/native-text-insertion-menu-dark.webp), [simulated typing](../assets/437-runtime-audit/settings/native-text-insertion-simulated-dark.webp), [light](../assets/437-runtime-audit/settings/light-text-insertion.webp) |
| Keyboard shortcuts | six entries named `<action> Primary shortcut` for Assistant mode, Cancel transcription, Open chat, Add to dictionary, Next writing style and Previous writing style, one `Add another` per row, section heading `Style switching`, `Close` | [dark](../assets/437-runtime-audit/settings/native-hotkey-shortcuts-dark.webp), [light](../assets/437-runtime-audit/settings/light-keyboard-shortcuts.webp) |
| Style hotkeys | 14 entries named `Shortcut for <style>` covering Polished, Verbatim, Email, Chat, Formal, Prompt, Bullets, Concise, Notes and the five local styles, `Cancel`, `Save` | [dark](../assets/437-runtime-audit/settings/native-style-hotkeys-dark.webp), [one field mid-edit](../assets/437-runtime-audit/settings/native-style-hotkeys-typed-dark.webp), [light](../assets/437-runtime-audit/settings/light-style-hotkeys.webp) |
| Diagnostics | `Open logs folder`, two paragraphs on what the bundle includes, sections `Version` (0.1.6), `User` (`local-user-id`), `Processing` (transcription local, post processing none, agent mode none, styling mode manual), `Close`, `Download` | [dark](../assets/437-runtime-audit/settings/native-diagnostics-dark.webp), [light](../assets/437-runtime-audit/settings/light-diagnostics.webp) |
| AI post processing | empty state "No API keys yet", `Add API key`, then the form with `Key name`, `Provider`, `API key`, and per provider `Base URL`, `API key (optional)` and `Include /v1 path` with `About the /v1 path setting`, mode tabs `API`, `Local`, `Off` | [empty](../assets/437-runtime-audit/settings/native-add-api-key-card-dark.webp), [form](../assets/437-runtime-audit/settings/native-add-api-key-dark.webp), [provider menu](../assets/437-runtime-audit/settings/native-add-api-key-providers-dark.webp), [Ollama](../assets/437-runtime-audit/settings/native-add-api-key-ollama-dark.webp), [OpenAI Compatible](../assets/437-runtime-audit/settings/native-add-api-key-openai-compatible-dark.webp), [Local tab](../assets/437-runtime-audit/settings/native-add-api-key-api-tab-dark.webp), [light empty](../assets/437-runtime-audit/settings/light-add-api-key-card.webp), [light form](../assets/437-runtime-audit/settings/light-add-api-key-form.webp) |
| Assistant mode | entry `Assistant hotkey`, toggles `Assistant mode` and `Power mode`, `Done`, and the nested `Enable power mode?` confirmation | [dark](../assets/437-runtime-audit/settings/native-assistant-mode-dark.webp), [power confirmation](../assets/437-runtime-audit/settings/native-assistant-power-mode-dark.webp), [light](../assets/437-runtime-audit/settings/light-assistant-mode.webp), [light power confirmation](../assets/437-runtime-audit/settings/light-power-mode.webp) |
| Join the beta channel | `Cancel`, `Join beta`, opened by the `Beta` tab of `Update channel` | [dark](../assets/437-runtime-audit/settings/native-update-channel-beta-confirm-dark.webp), [light](../assets/437-runtime-audit/settings/light-beta-confirm.webp) |
| Multi-device | toggles `Receive from another device` and `Send to another device`, `Copy invite`, `Import invite`, `Start receiver automatically`, `Receiver port` with `Apply`, `Device ID`, `Connect address`, `Shared secret`, `Add device`, `Close` | [dark](../assets/437-runtime-audit/settings/native-multi-device-dark.webp), [receiver on](../assets/437-runtime-audit/settings/native-multi-device-receive-dark.webp), [both on](../assets/437-runtime-audit/settings/native-multi-device-both-dark.webp), [send blocked](../assets/437-runtime-audit/settings/native-multi-device-send-blocked-dark.webp), [light](../assets/437-runtime-audit/settings/light-multi-device.webp) |
| Add trusted device | entries `Name`, `Device ID`, `Receiver address`, `Shared secret`, combo `Role` and combo `Platform`, `Cancel`, `Save`, and the validation message the empty save draws | [form](../assets/437-runtime-audit/settings/native-multi-device-add-device-dark.webp), [invalid save](../assets/437-runtime-audit/settings/native-add-device-invalid-dark.webp), [light invalid save](../assets/437-runtime-audit/settings/light-add-device-invalid.webp) |
| Import pairing invite | entry, `Pair` disabled while the entry is empty, `Cancel` | [dark](../assets/437-runtime-audit/settings/native-import-invite-dark.webp), [light](../assets/437-runtime-audit/settings/light-import-invite.webp) |
| Configure input permissions | `Cancel`, `Continue`, body "This requires administrator privileges to configure global input capture (uinput/udev). Continue?" | [confirm](../assets/437-runtime-audit/settings/native-input-permissions-dark.webp), [after Continue](../assets/437-runtime-audit/settings/native-input-permissions-continue-dark.webp), [light](../assets/437-runtime-audit/settings/light-input-permissions.webp) |
| Create a backup | `Backup password` and `Confirm password` with "At least 8 characters" and "mausVoice cannot recover this password. Without it, the backup cannot be opened.", then "Saving your backup" with `Encrypt the file`, a progress bar and `Stop backup`, then "Backup ready" with the saved path, a counts table, `Show in folder`, `Create another` and `Done` | [passphrase](../assets/437-runtime-audit/settings/create-backup-passphrase-dark.webp), [progress](../assets/437-runtime-audit/settings/create-backup-progress-dark.webp), [done](../assets/437-runtime-audit/settings/create-backup-done-dark.webp), [light](../assets/437-runtime-audit/settings/light-create-backup.webp) |
| Restore from a backup | `Choose file`, "Review this backup" with the same counts, "This replaces your current data. It cannot be undone here.", `Type restore to confirm.`, then "Restoring your backup" with `Open the backup`, `Replace your data`, "Cleaning up the file" and `Stop` | [empty](../assets/437-runtime-audit/settings/restore-backup-dark.webp), [file chosen](../assets/437-runtime-audit/settings/restore-backup-filled-dark.webp), [review](../assets/437-runtime-audit/settings/restore-backup-review-dark.webp), [confirm typed](../assets/437-runtime-audit/settings/restore-backup-confirm-typed-dark.webp), [restoring](../assets/437-runtime-audit/settings/restore-backup-restoring-dark.webp), [progress](../assets/437-runtime-audit/settings/restore-backup-progress-dark.webp), [light](../assets/437-runtime-audit/settings/light-restore-backup.webp) |

The frames and the tree record these results:

- Two of these dialogs open another confirmation on top. `Power mode` raises
  `Enable power mode?` with three paragraphs, including "commands run with your full
  user permissions" and "You will still be asked to approve each command before it
  runs". `Update channel` Beta raises `Join the beta channel?` with "Returning to
  stable can wait until a newer stable release passes your beta version." Cancelling
  either leaves the toggle off and the channel on Stable, measured by re-reading the
  toggles and the `Stable` tab after the cancel.
- The segmented controls and the selects ignore the accessibility press action.
  `doAction` on the `Beta` tab at 1370,818 by 72 by 39 raised no error and changed
  nothing; a pointer click at its centre opened the dialog, and Space on the focused
  tab opened the same dialog. `doAction` on the `Provider` combo box at 492,560 by
  516 by 40 produced no menu, while a pointer click listed ten providers. Both
  controls render as non-button elements with `role="tab"` and `role="combobox"`, so
  the press action reaches no handler.
- Opening a select takes the dialog out of the accessibility tree. With the provider
  menu open the whole tree held 19 nodes, the frame, the document, the list box and
  its ten items, and no dialog, heading, entry or button, while the dialog stayed on
  screen. A screen reader user loses the form for as long as the menu is open.
- The toast is not exposed. "Input permissions configured." is drawn in the bottom
  right of
  [the post-Continue frame](../assets/437-runtime-audit/settings/native-input-permissions-continue-dark.webp)
  and no live region, alert or the string itself appears in the tree, the same result
  the send-blocked toast gave. The app does expose alerts elsewhere
  (`apps/desktop/src/components/login/LoginForm.tsx:121`,
  `apps/desktop/src/components/settings/CreateBackupDialog.tsx:353`), so the gap is
  in the shared snackbar path rather than a global choice.
- The multi-device validation message is visual only. Saving the empty Add trusted
  device form drew "Name, device ID, receiver address, and shared secret are
  required." and the tree exposed that box as `notification` with an empty name and
  no text, every required entry reported `invalid False`, and the only paragraphs in
  the dialog are the helper lines "Example: 192.168.1.25:43123" and "Use the same
  secret on the other device." A screen reader user hears no error and no field is
  marked invalid.
- Send with no paired target reverts and explains. Turning `Send to another device`
  on returned the switch to off, kept focus on it, and raised "Pair a receiver
  first." in a toast, and the store matched the knob after 3 seconds.
- Dialog headings take the name of the control inside them. The measured names are
  `AI post processing Close`, `Audio Close`, `Assistant mode Beta Close` and
  `Diagnostics Open logs folder`, with the inner buttons exposed separately, so a
  screen reader hears the heading and the control as one string.
- Five buttons carry a leading zero-width space in their accessible name:
  `Add API key`, `Add another` four times and `Download`. The frame shows ordinary
  right-aligned labels and the tree reports `\u200b` before each one.
- The microphone dialog commits each toggle as it moves. Flipping `Keep the
  microphone ready` on left `Save changes` disabled, and the value survived `Close`
  and a reopen, so the toggles are not draft state and `Save changes` applies the
  device selection only. `Record` became `Finish` while capturing, and `Play`
  stayed disabled until a clip existed.
- Playback is real audio rather than a silent control. With the clip playing,
  `pactl list short sink-inputs` listed a `float32le 2ch 44100Hz` stream and an
  `s16le 1ch 44100Hz` stream named `ALSA plug-in [mausVoice]`.
- Input permissions reports success without a visible approval. `Continue` closed
  the dialog and the success toast appeared within four seconds while the session
  showed an `xdg-desktop-portal-gtk` window and no credential prompt on screen.
  `apps/desktop/src/components/settings/pages/SystemSettingsPage.tsx:99` maps the
  native `success` result to that toast. The audit records the sequence and does not
  claim the uinput rule was verified as applied.
- The empty `Import pairing invite` has no error state to capture. `Pair` is
  disabled, and the frame before and after a press of it differ by 0 pixels
  (`compare -metric AE` returned 0), so the control cannot be submitted empty.
- The update channel lives only on the System pane. Pressing the `Try beta builds
  early` tip card dismissed the card, left the channel on Stable and opened nothing,
  so the card is a nudge toward the pane rather than a switch.

## Remaining gaps

- Packaged native WebView runs on macOS and Windows. Their installers are inspected
  above, byte for byte, but neither was executed. Linux is the only platform with a
  packaged run.
- The WebDriver suite. `tauri-driver` and `WebKitWebDriver` are not installed.
- All sixteen dialogs now have a light frame, and every row of the seven tables
  carries one beside its dark frames. Nine frames came from the packaged window
  after the theme menu switched it to `Light`. They cover seven dialogs, because AI
  post processing has an empty state and a form, and the Assistant mode frame there
  is its nested power confirmation rather than the dialog. The other ten frames were
  taken on the simulated desktop, described above, at 1280 by 860 and 2x. They cover
  the nine dialogs the packaged run left without a light dialog frame, and the tenth
  is the phrase-expanded state of voice activation. The light frames of Create a
  backup and Restore from a backup show the first step only, because the progress,
  review and restoring steps need a backup file the preview does not have. Those
  later steps remain dark only.
- The app window vanished once mid-run. `/tmp/app.log` records
  `Unhandled rejection: window.destroy not allowed. Permissions associated with this
  command: core:window:allow-destroy` at 19:51:17 and the X root was black from then
  on. The capability list grants `core:window:allow-close` and not `allow-destroy`,
  and no source file calls `destroy()` on a window, so the caller is inside the
  bundled code and could not be attributed. The app was relaunched and the same
  steps then completed. The audit records the observation and does not name a
  cause.
- Orca speaking every dialog. It reads the onboarding nested confirmation in full
  once a session bus exists, and the earlier focus failure was the harness. The eight
  settings panes and the sixteen dialogs they open were driven by AT-SPI actions and
  clicks without Orca speech, so their spoken output is unproven.
- The stepper chevrons on the two number fields were not clicked. Typing a value, the
  blur validation and the accepted zero were exercised, and the up and down buttons
  were not. The missing exposure of those fields, and of the two Overview navigation
  links, needs a fix decision and is not part of this record.
- A physical sound card, speaker and microphone. Output and capture are proved
  against PulseAudio null devices; hardware is not.
- The rdev hotkey and any interaction with the pill overlay. Neither can be driven
  here, because the sandbox has no `/dev/input`, no `/dev/uinput` and no compositor.
- OS display scaling inside the packaged app at 125 percent. 150 and 200 percent are
  captured above.
- The maximize cell's caption tooltip, `Tooltip:520` in `components/root/TitleBar.tsx`.
  Base `506f8aa5f` added it with the Windows caption overlay, and it opens only from
  `caption-maximize-hover`, which the native child window emits when it owns the pointer.
  `useNativeMaximizeButton` binds no listener unless `hasNativeWindow()` is true, and
  `utils/env.utils.ts:25` returns false whenever `__FAKE_TAURI_HOST__` is set, which both
  preview hosts set by construction (`apps/preview/verify-harness/fake-tauri.ts:29`). The
  simulated desktop therefore renders the cell but can never put it in the `hover` state
  the tooltip waits for, and Linux reaches no Windows caption cells at all. The behaviour
  is proved in jsdom instead, at `TitleBar.test.tsx:561`, which asserts the label appears
  only after `tooltipOpenDelayMs`, reads `Maximize`, and closes when the pointer leaves.
  A frame needs a Windows 11 desktop with the overlay running, which this sandbox is not.
- The queue at [437-overlay-audit-queue.md](437-overlay-audit-queue.md) remains the
  candidate list for native and platform surfaces that the preview rounds cannot
  reach. Every surface the round-four and round-seven reconciliations listed as
  unframed is framed above, and each round heading states how many of its
  candidates that round closed.

## Re-check the record

The counts above are mechanical. The first block prints them and fails when a round row
misses a theme or links a file that is not in the tree. It reads the record and the
images beside it and captures nothing. The second block checks the pixels those links
point at, so a row that cites two frames of the same theme, or a frame too small to show
a surface, fails instead of passing on the presence of a link.

```bash
python3 - <<'PY'
import collections, os, re
doc = "docs/decisions/437-runtime-instance-audit.md"
root = os.path.dirname(doc)
text = open(doc).read()
tables, current, start = [], [], 0
for number, line in enumerate(text.split("\n"), 1):
    if line.strip().startswith("|"):
        start = start or number
        current.append(line)
    elif current:
        tables.append((start, current))
        current = []
if current:
    tables.append((start, current))
rows = []
for start, table in tables:
    head = table[0].lower()
    if "dark" not in head or "light" not in head:
        continue
    if "instance" not in head and "| id |" not in head:
        continue
    columns = [cell.strip().lower() for cell in table[0].strip().strip("|").split("|")]
    name = columns.index("instance") if "instance" in columns else columns.index("id")
    for row in table[2:]:
        cells = [cell.strip() for cell in row.strip().strip("|").split("|")]
        match = re.fullmatch(r"`([^`]+)`", cells[name]) if len(cells) > name else None
        if match:
            rows.append((match.group(1), row, start))
links = lambda text: [l for l in re.findall(r"\]\(([^)]+)\)", text) if not l.startswith("http")]
path = lambda link: os.path.normpath(os.path.join(root, link.split("#")[0]))
ids = [name for name, _, _ in rows]
print(f"rows {len(rows)} unique {len(set(ids))} repeats "
      f"{[n for n, c in collections.Counter(ids).items() if c > 1]}")
for name, row, line in rows:
    dark = [l for l in links(row) if "dark" in l]
    light = [l for l in links(row) if "light" in l]
    assert dark and light, f"{name} at line {line} misses a theme"
    for link in links(row):
        assert os.path.exists(path(link)), f"{name} at line {line} links a missing {link}"
relative = links(text)
print(f"relative links {len(relative)} files {len({path(l) for l in relative})}")
print("every round row carries both themes, every link resolves")
PY
```

It pairs each row's dark and light frames, measures mean luminance with Pillow, and fails
when a light frame is not brighter than its dark counterpart, when the pair is byte
identical, or when an evidence image is smaller than 400 by 300. Measured on 2026-12-30:
235 images over 106 pairs, 0 pairs out of order, 0 byte-identical pairs, and no image
below 400 by 300. The ordering is measured per row against the partner that row links, so
a frame reused across rows is judged in the context it is cited from.

```bash
python3 - <<'PY'
import hashlib, os, re
from PIL import Image, ImageStat
doc = "docs/decisions/437-runtime-instance-audit.md"
root = os.path.dirname(doc)
text = open(doc).read()
tables, current, start = [], [], 0
for number, line in enumerate(text.split("\n"), 1):
    if line.strip().startswith("|"):
        start = start or number
        current.append(line)
    elif current:
        tables.append((start, current))
        current = []
if current:
    tables.append((start, current))
rows = []
for start, table in tables:
    head = table[0].lower()
    if "dark" not in head or "light" not in head:
        continue
    if "instance" not in head and "| id |" not in head:
        continue
    columns = [cell.strip().lower() for cell in table[0].strip().strip("|").split("|")]
    name = columns.index("instance") if "instance" in columns else columns.index("id")
    for row in table[2:]:
        cells = [cell.strip() for cell in row.strip().strip("|").split("|")]
        match = re.fullmatch(r"`([^`]+)`", cells[name]) if len(cells) > name else None
        if match:
            rows.append((match.group(1), row, start))
links = lambda text: [l for l in re.findall(r"\]\(([^)]+)\)", text) if not l.startswith("http")]
path = lambda link: os.path.normpath(os.path.join(root, link.split("#")[0]))
digest = lambda f: hashlib.sha256(open(f, "rb").read()).hexdigest()
luminance = lambda f: ImageStat.Stat(Image.open(f).convert("L")).mean[0]
images, pairs, inverted, identical, tiny = set(), 0, [], [], []
for name, row, line in rows:
    dark = [path(l) for l in links(row) if "dark" in l]
    light = [path(l) for l in links(row) if "light" in l]
    for d, l in zip(dark, light):
        pairs += 1
        if luminance(d) >= luminance(l):
            inverted.append((name, line))
        if digest(d) == digest(l):
            identical.append((name, line))
    for image in dark + light:
        images.add(image)
        with Image.open(image) as im:
            if im.size[0] < 400 or im.size[1] < 300:
                tiny.append((name, line, im.size))
print(f"images {len(images)} pairs {pairs} inverted {len(inverted)} "
      f"identical {len(identical)} tiny {len(tiny)}")
assert pairs and not (inverted or identical or tiny), (inverted, identical, tiny)
print("every light frame is brighter than its dark partner, no pair repeats a file")
PY
```

## Reproduce

```bash
pnpm install
pnpm --filter desktop dev:preview                      # head, port 1420

git worktree add --detach ../mausVoice-base437 00bbb61b
ln -sfn "$PWD/node_modules" ../mausVoice-base437/node_modules
ln -sfn "$PWD/apps/desktop/node_modules" ../mausVoice-base437/apps/desktop/node_modules
(cd ../mausVoice-base437/apps/desktop && VITE_FLAVOR=preview "$PWD/apps/desktop/node_modules/.bin/vite" \
  --mode preview --port 1421 --host 0.0.0.0)           # base, port 1421

npm install --prefix "${TMPDIR:-/tmp}/ui-capture-deps" playwright-core@1.49.1
npm install --prefix "${TMPDIR:-/tmp}/imgdiff" pngjs pixelmatch
# settings light frames: open /?previewDialog=<id>, or click the pane row on
# /dashboard/settings/<pane>, then Page.captureScreenshot in webp at quality 90
# at 1280 by 860 with deviceScaleFactor 2
# state-gated: open ?scenario=populated&previewDialog=<id> on 1420 (head) and 1421 (base)
# core: node "${TMPDIR:-/tmp}/cap/tour2.mjs" dark|light
# expanded: node "${TMPDIR:-/tmp}/cap/tour3.mjs" dark|light
# chats context menu: node "${TMPDIR:-/tmp}/cap/chats1.mjs" dark|light
# accessibility tree: node "${TMPDIR:-/tmp}/cap/ax20.mjs" dark
# scaling: node "${TMPDIR:-/tmp}/cap/scaling.mjs"
```

Packaged, AT-SPI and audio:

```bash
pnpm --filter desktop tauri build --bundles deb
sudo apt-get install -y libgtk-layer-shell0
sudo dpkg -i apps/desktop/src-tauri/target/release/bundle/deb/mausVoice_0.1.6_amd64.deb

# 100 percent, 150 percent text and 200 percent UI under Xvfb
GDK_BACKEND=x11 WEBKIT_DISABLE_COMPOSITING_MODE=1 /usr/bin/mausVoice
GDK_BACKEND=x11 GDK_DPI_SCALE=1.5 WEBKIT_DISABLE_COMPOSITING_MODE=1 /usr/bin/mausVoice
Xvfb :98 -screen 0 2560x1600x24
DISPLAY=:98 GDK_BACKEND=x11 GDK_SCALE=2 WEBKIT_DISABLE_COMPOSITING_MODE=1 /usr/bin/mausVoice

# AT-SPI tree. Start the app once, read org.a11y.Bus.GetAddress, restart the app
# with AT_SPI_BUS_ADDRESS set to that address, then run the probe.
/usr/bin/python3 /tmp/atspi_deep.py

# Orca 48.1 with speech-dispatcher
orca --debug-file /tmp/orca.log
grep "SPEECH OUTPUT" /tmp/orca.log

# Virtual audio device
pulseaudio --start --exit-idle-time=-1
pactl load-module module-null-sink sink_name=mvtest
pactl load-module module-remap-source master=mvtest.monitor source_name=mvmic
parec -d mvtest.monitor --raw --rate=44100 --channels=2 --format=s16le > /tmp/audio.raw
sox -t raw -r 44100 -e signed -b 16 -c 2 /tmp/audio.raw -n stat
```

Packaged AppImage, the native round. The app runs with its own `HOME`, which needs an
asoundrc that sends ALSA default to the pulse plugin and a copy of the PulseAudio
cookie, and it needs a window manager and a session bus that Orca shares:

```bash
printf 'pcm.!default { type pulse }\nctl.!default { type pulse }\n' > "$APP_HOME/.asoundrc"
mkdir -p "$APP_HOME/.config/pulse"
cp "$PULSE_HOME/.config/pulse/cookie" "$APP_HOME/.config/pulse/cookie"

openbox &                                  # the webview needs focus to take keys
dbus-daemon --session --fork --print-address=1 --print-pid=1
DISPLAY=:79 XDG_RUNTIME_DIR="$PULSE_RUNTIME" PULSE_SOURCE=maus_sink2.monitor \
  HOME="$APP_HOME" ./squashfs-root/AppRun &
orca --replace --debug-file /tmp/orca.log -d all &
# onboarding is driven by AT-SPI role and name through pyatspi, then read the log
grep "SPEECH OUTPUT" /tmp/orca.log
parec -d maus_sink.monitor --file-format=wav /tmp/orca-speech.wav &
```

The core frames come from `acc1d607` and `6f49a2c2`. The expanded frames come from
`273bd0fc` and `00bbb61b`. The base worktree is temporary and is not committed.
