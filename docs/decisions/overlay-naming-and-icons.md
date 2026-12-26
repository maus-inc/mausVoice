# Overlay naming and icons: title ids are shared, Lucide is the icon baseline

## Context

Two pattern classes in the audit were found in more than one file and fixed only
where the audit's acceptance criteria reached. Both are recorded here so the next
person inherits the finding rather than the symptom.

**Dialog naming.** A dialog that renders `DialogTitleWithClose` is labelled, and
`useDialogTitleId` keeps one id flowing from the close button to the title to the
dialog's `aria-labelledby`.

The gap is *not* "no `aria-labelledby` in the source", and the audit's first pass
got this wrong in a way worth recording. MUI's `Dialog` generates an id, puts it
in context as `titleId`, and `DialogTitle` defaults its own `id` to that value
(`Dialog.js` builds the context, `DialogTitle.js` reads it). A bare
`<Dialog><DialogTitle>` therefore already names itself. Rendering one against
this version and reading the role element confirms it: `aria-labelledby` is set
and resolves to the title's text. Measuring it stopped a change that would have
added a redundant id to twenty dialogs, threaded a `useDialogTitleId` hook into
each, and claimed an accessibility fix that fixed nothing.

The real gap is a dialog where none of the three routes applies: a heading that
is not a `DialogTitle` child (nothing to auto-wire), no `aria-labelledby` passed
explicitly, and no `aria-label`. `SignInAccountStep`'s email dialog was that
case: it renders `LoginForm` directly under `DialogContent` and had no title at
all. It now renders `DialogTitleWithClose` with the shared id, so the visible
heading and the spoken name are the same string.

The invariant is enforced rather than remembered: `dialog-accessible-name.test.ts`
walks every component that renders a `Dialog` and requires one of the three
routes, plus a second check that an explicit `aria-labelledby` points at an id
the same file renders, because a dangling reference resolves to an empty name
while reading as if it were handled.

**Icons.** The design baseline is Lucide at 1.9 stroke, sized 22/20/18/16. The
audit found roughly fourteen sites importing `@mui/icons-material`, which draws at
a different weight and corner, and it found two `aria-label` strings written in
English in the source rather than through `react-intl`.

## Decision

A dialog names itself by exactly one of three routes, in this order of
preference: a `DialogTitle` child (MUI wires it, no id in the call site); a
`DialogTitleWithClose` child plus `useDialogTitleId` when the dialog also needs a
close affordance; `aria-labelledby` on the `Dialog` with the id rendered by hand
when the title cannot be a `DialogTitle`. `aria-label` is the last resort for a
dialog with no visible heading at all. A title rendered as plain text under
`DialogContent` is the pattern that leaves a dialog unnamed, and it is what
`SignInAccountStep` did.

New icon usage is Lucide, imported per icon, at `strokeWidth={1.9}`. There is no
size-based exception: at 16 the weight reads slightly heavier than at 22, which is
the intended effect of one stroke across the set, not a reason to draw a second
weight. A size that genuinely needs a different stroke is a baseline change and
belongs in `apps/desktop/docs/design-system-baseline.md` with its own reason. `@mui/icons-material` stays in the dependency
tree because swapping every icon is a separate piece of work with its own visual
diff, but no new site is added.

That "no new site" rule is not an aspiration, and the five files above are the
exact scope of the exception rather than a count that happens to be five. The
exception is the *files*, not the import: touching one of those five surfaces for
another reason is the moment to convert it, and a sixth file acquiring the import
is the failure. Nothing enforces this yet, which is why it is written down here as
a named list instead of described as a trend.

`aria-label` never carries an English literal. It goes through `intl.formatMessage`,
or the control is named by visible text.

## Consequences

The naming fix and the icon fix are cheap per file and expensive per pattern, so
this record deliberately does not claim they are done. What it does is state the
shape the remaining files have to take, so the next pass is mechanical instead of
an audit: for each dialog, does its heading reach `aria-labelledby`; for each
icon, is it Lucide and is its label translated.

## What the audit actually found, per surface

The complaint this replaces was fair: a decision record that says "the remaining
files have to take the shape below" is a plan, not a result. This is the result,
measured from the tree by walking every component that renders a `Dialog` rather
than by sampling. The selector is written down so the count can be re-taken
rather than trusted: `rg -l --glob '*.tsx' --glob '!*.test.tsx' --glob
'!*.spec.tsx' --glob '!*.stories.tsx' '<Dialog([[:space:]>]|$)'
apps/desktop/src/components`. The delimiter excludes `<DialogTitle` and
`<DialogActions`; the end-of-line alternative includes a multiline opening tag.
This is a source-text inventory, not a JSX parser. After the base branch removed
`PersonalApiKeyDialog.tsx` in PR #460, that query returns thirty-two files, and
`grep -l '@mui/icons-material'` over those files returns exactly the five below.

Each file is listed below. The thirty-two files do not equal thirty-two
dialogs: `MultiDeviceDialog.tsx` renders three, and `ApiKeyList.tsx` renders a
delete confirmation. The scan checks a naming route at file level, not every
conditional state. A dialog is named by a `DialogTitle` child, by an explicit
`aria-labelledby`, or by `aria-label` on the paper. The interaction record
separates observed nested dialogs from the remaining checks.

| Surface | Named by | Icons | Finding |
| --- | --- | --- | --- |
| `common/ConfirmDialog.tsx` | `DialogTitle` | clean | clean |
| `common/PromptLeave.tsx` | `DialogTitle` | clean | clean |
| `dashboard/FeatureReleaseDialog.tsx` | paper `aria-label` | MUI | MUI icons, low |
| `dashboard/PermissionsDialog.tsx` | `DialogTitle` | MUI | MUI icons, low |
| `root/UpdateDialog.tsx` | `DialogTitle` | MUI | MUI icons, low |
| `dictionary/AddTermDialog.tsx` | `DialogTitle` | clean | clean |
| `onboarding/SignInAccountStep.tsx` | `DialogTitle` | clean | Chromium fixture checked the email dialog, its password visibility controls, validation and Escape in both schemes; see `overlay-interaction-evidence.md`. Live account creation remains unverified. |
| `root/ChangelogDialog.tsx` | `DialogTitle` | clean | clean |
| `root/ElevationDeclinedDialog.tsx` | `DialogTitle` | clean | clean |
| `root/GpuMigrationDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/AIAgentModeDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/AIPostProcessingDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/AITranscriptionDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/ApiKeyList.tsx` | `DialogTitle` | clean | clean |
| `settings/AppKeybindingsDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/AudioDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/ChangePasswordDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/ClearLocalDataDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/DeleteAccountDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/DiagnosticsDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/DictationLanguageDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/MicrophoneDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/MultiDeviceDialog.tsx` | `DialogTitle` | clean | Main, Add trusted device and Import pairing invite dialogs. Chromium checked default and validation states, plus synthetic add and edit; live pairing and restart persistence remain unverified. |
| `settings/ProfileDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/ShortcutsDialog.tsx` | `DialogTitle` | clean | clean |
| `settings/StyleHotkeysDialog.tsx` | `DialogTitle` | clean | clean |
| `styling/StylingDialog.tsx` | `DialogTitle` | MUI | MUI icons, low |
| `tones/ToneCreateWizard.tsx` | `DialogTitle` | clean | clean |
| `tones/ToneEditForm.tsx` | `DialogTitle` | clean | clean |
| `transcriptions/RetranscribeDialog.tsx` | `DialogTitle` | clean | clean |
| `transcriptions/TranscriptionDetailsDialog.tsx` | `DialogTitle` | MUI | MUI icons, low |
| `transcriptions/TranscriptionsPage.tsx` | `DialogTitle` | clean | clean |

Low, not high, and deliberately left: swapping a glyph family changes every one
of those surfaces visually, which belongs in its own diff where the before and
after can be reviewed as pictures. Adding it here would have put an unrelated
visual change inside a layout audit. The rule that stops the number growing is
in the next section.

Typography was the other measured defect. Five dialogs rendered their heading as
a nested `variant="h6"` inside `DialogTitle`, which draws the same words a step
smaller than every other dialog title. Four were changed: `ChangePasswordDialog`
and `DeleteAccountDialog` now let `DialogTitle` set the type (the second keeps the
destructive colour, which is its actual signal), and `PermissionsDialog` and
`TranscriptionsPage` use `subtitle1`, which is the step their context wants.
`ShortcutsDialog` keeps `h6` because it is a group heading under the title rather
than the title, and now carries the weight that marks it as one.

The audit's own acceptance criteria covered the overlays named in issue #437:
`AddTermDialog` now uses Lucide throughout and its two fields are named by visible
labels, and `AudioDialog` is fully named, including the sliders and the switch's
title and description. The count is no longer carried in the pull request alone:
the per-surface table above is in this file, so the gap is checkable after the
pull request is closed rather than only while it is open.

## The non-dialog half of the inventory

The table above counts dialogs, because a dialog is the easy thing to count. The
issue asked for the popup and overlay class, not the dialog class, so the rest is
recorded here with the same rule: each surface on its own line, with what was
found rather than a total.

The selector matters more here than it did for dialogs. Some named components
own a layer directly while others delegate to another component or expand inline.
The distinctions below are source findings, not proof of an interactive audit:

| Surface | Opens a layer? | Finding |
| --- | --- | --- |
| `common/MenuPopover.tsx` | yes, `Popover` | paper uses `chromeMenuPaperSx`; its modal stacking is provided by MUI rather than the context-menu z-index token |
| `common/ContextMenuSurface.tsx` | yes, via `MenuPopover` | clean: radius, ring and z-index all from `chromeMenu.ts` |
| `common/ConditionalTooltip.tsx` | yes, `Tooltip` | clean: a pass-through, so every tooltip wears the `MuiTooltip` override |
| `common/StatusTooltip.tsx` | yes, `Tooltip` | Named focus/click status used by managed dictionary and style controls. Focused status now survives pointer departure; a managed dictionary action fixture checked mixed input in both themes and sizes. Other consumers were not individually rechecked for that case. |
| `common/PromptLeave.tsx` | yes, `Dialog` | Source search found no consumers in the desktop tree. Its navigation blocker has not been exercised as a live route. |
| `common/ToolParamsTooltip.tsx` | yes, `Popover` | fixed: parameters needed for a permission decision were hover-only and long content extended outside the viewport; the named button now opens a bounded, scrollable and dismissible surface |
| `MuiTooltip` theme override | — | fixed: stock MUI grey in both schemes replaced by the scheme's own inverted ink, at `OVERLAY_RADIUS.tooltip` |
| `Select` menus (18 desktop call sites, excluding preview) | yes | clean: they resolve to the `MuiPopover.paper` override, which the radius ladder owns |
| `settings/FreeSoloModelAutocomplete.tsx` | yes, `Autocomplete` | MUI builds its own `Paper` (`MuiAutocomplete-paper`), not `MuiPopover`. In a Chromium component harness with the production theme and three fixture models, the open paper measured 14px in light and dark; ArrowDown and Enter selected the first option. This does not verify the provider connection or full dialog path. |
| `settings/OllamaModelPicker.tsx` | yes, via `FreeSoloModelAutocomplete` | Chromium checked synthetic loading, connection failure, keyboard selection and dismissal in both schemes at 360 × 380. Real Ollama connections and native persistence remain unverified. |
| `settings/OpenAICompatibleModelPicker.tsx` | yes, `Autocomplete` | In a Chromium fixture with synthetic responses, loading, keyboard selection and the manual-entry fallback were checked in both schemes at 360 × 380. Live endpoints and native Tauri remain unverified. |
| `settings/OpenRouterModelPicker.tsx` | no | **not an overlay**: it expands inline (`const [expanded, setExpanded]`) and draws a `Paper` in the page flow, so it is page content rather than a layer |

A further search for direct and wrapped tooltip, menu and autocomplete usage
revealed additional instances that the first inventory missed. Their purpose is
listed below; except where noted, interactive states still need individual visual
verification. A shared theme override is not evidence that every instance is
usable.

| Surface | Purpose / source finding |
| --- | --- |
| `chats/ConversationListItem.tsx` | Conversation options and context menus. In a Chromium component harness with a long title, Tab revealed the contextual options button, Enter opened Delete, and Escape returned focus. Right-click opened Delete conversation and Escape closed it. Both themes were checked at 360 × 380; deletion was not executed. |
| `common/OverflowTypography.tsx` | Reveals clipped text on hover and keyboard focus. Focused standalone text and clickable rows now retain the tooltip when the pointer leaves; both were checked in a Chromium component harness in both themes and sizes. Actual routes, native Tauri and screen readers remain unverified. |
| `common/Section.tsx` | Defines a blocked-section tooltip. A desktop source search found no direct consumer; the component catalogue does render enabled and blocked examples in `apps/preview/src/demos/layout.tsx`. Desktop runtime reachability has not been established. |
| `common/ToolPermissionPrompt.tsx` | Uses `ToolParamsTooltip` to disclose tool parameters. |
| `dictionary/DictionaryRowActions.tsx` | The organization-managed explanation was hover-only on a disabled icon. It is now a named, keyboard- and click-operable status button; Chromium component checks covered both themes. |
| `home/ActivityHeatmap.tsx` | Per-day activity tooltip. The single focusable viewport now supports arrow-key exploration, Home and End, with a visible tooltip and live announcement; it does not add hundreds of tab stops. Chromium preview checked navigation, scrolling and Escape in both themes. |
| `home/GettingStartedList.tsx` | Onboarding item information tooltip. Its button has a visible focus ring and accessible name; focused help now survives pointer departure. Chromium checked both themes and sizes with the checklist visibility guard temporarily bypassed. Native app detection and screen readers remain unverified. |
| `home/HomeAnalyticsGrid.tsx` | Chromium preview checked the speed explanation in both themes and sizes. It now remains visible when the pointer leaves a focused card, and Escape dismisses it; the shortest preview leaves the card partially below the viewport. Native and screen-reader behavior remain unverified. |
| `microphone/MicrophoneSelector.tsx` | Microphone select, labelled by its input label; the blank divider option is hidden and long synthetic device names truncate without horizontal overflow. Chromium preview checked keyboard selection and dismissal in verified light and dark schemes at both sizes. Real device discovery and native persistence remain unverified. |
| `onboarding/BouncyTooltip.tsx` and `TutorialForm.tsx` | Anchored tutorial coach marks: hidden guidance remained in the accessibility tree. The shared component now hides inactive content from that tree; a Chromium component harness checked both visibility states in both schemes. The real onboarding flow and dictation remain unverified. |
| `root/Header.tsx` | Account menu and a separate conditional GPU migration button. In the dark WebKitGTK preview, the account button opened the menu with My profile, and Escape closed it. In Chromium, Enter opened it and Escape returned focus to the trigger. The GPU-specific button opened its dialog and restored focus after Escape in both Chromium themes and sizes with a synthetic GPU build identifier; actual GPU builds and the download remain unverified. |
| `root/SenderReceiverChip.tsx` | Sending and receiving status tooltips were pointer-only; both chips now expose their descriptions on keyboard focus, with a visible ring, and retain them when the pointer departs. A Chromium component harness checked mixed input in both schemes; native device routing remains unverified. |
| `root/ThemeModeToggle.tsx` | Theme selection menu. Chromium component checks found a 28px paper and 21px rows; both now use the 12px menu rung. Enter, Escape and focus return were checked in both themes; native title-bar behavior remains unverified. |
| `settings/AITranscriptionConfiguration.tsx` | Processing-device and local-model menus were checked in verified light and dark Chromium at 360 × 380 and 800 × 600. The model list no longer exposes headings as options or overlaps sticky headers, and both lists fit long content. Device choices were injected synthetic data; native discovery, model downloads and persistence remain unverified. |
| `settings/ApiKeyList.tsx` | Model `Autocomplete` and API-key action tooltips. |
| `settings/AppKeybindingsDialog.tsx` | Default and per-app insertion selects; their names and selected conditional typing controls were checked in Chromium. |
| `settings/DictationLanguageDialog.tsx` | Language selects; the open paper was measured and adding a language was checked in Chromium. |
| `settings/MultiDeviceDialog.tsx` | Device role and platform selects were checked in the add form. The Active receiver select now has a name and fits narrow windows and long names; selection and focus were checked with synthetic receivers in Chromium. Actual pairing, native persistence and device-dependent targets remain unverified. |
| `settings/OpenRouterProviderRouting.tsx` | With synthetic provider data, Chromium opened the Add provider picker from two expanded routing cards; labels are now unique, options fit at 360 × 380, and Escape returned focus in both themes. Deferred-write tests cover the busy guard and retry. Live provider loading, persistence and failure remain unverified. |
| `settings/SettingRowControls.tsx` | Three current `SettingSelect` consumers: Dictation language, Pill position modifier and Loading indicator. Chromium preview checked their names, keyboard and pointer selection, Escape and focus return at 360 × 380 and 800 × 600 in both verified schemes; see `overlay-interaction-evidence.md`. Native writes and other direct select components remain separate checks. |
| `settings/ProviderFormFields.tsx` | The optional `/v1` endpoint explanation remains visible when the pointer leaves a keyboard-focused help button. Chromium checked focus, dismissal and switch operation in both themes and sizes; see `overlay-interaction-evidence.md`. Live endpoints, native persistence and screen readers remain unverified. |
| `settings/SettingSummaryRow.tsx` | All five visible shortcut summaries showed explanations on focus in the earlier Chromium overview check. Focused help now survives pointer departure; Hold to dictate was rechecked in both themes and sizes. Other summary rows were not individually rechecked for mixed input. Native and screen-reader behavior remain unverified. |
| `styling/AppStylingRow.tsx` | Per-app paste keybind menu; a Chromium component harness verified keyboard opening, geometry and Escape/focus return in both themes at 360 × 380. Selection and native persistence remain unverified. |
| `styling/ManualAddStyle.tsx` | Managed and last-selected explanations are visible in the menu item, not only on its pointer-only icons. Chromium component checks covered keyboard navigation and geometry in both themes. |
| `styling/ManualStylingRow.tsx` | The managed-style explanation is now a named status button; Chromium component checks covered focus, click and Escape in both themes. |
| `styling/StylingDialog.tsx` | The managed-style explanation is now a named status button, separate from the dialog's accessible title. Chromium component checks covered focus and Escape in both themes. The Edit style button's tooltip also appeared on keyboard focus; Escape dismissed both that label tooltip and the dialog. |
| `tones/ToneSelect.tsx` | The explanation for a non-editable global style is visible within its option. Chromium component checks covered geometry and Escape in both themes. |
| `transcriptions/RetranscribeDialog.tsx` and `TranscriptionsPage.tsx` | Style and language selects in Retranscribe and Import audio; Chromium keyboard, focus and paper geometry are recorded in `overlay-interaction-evidence.md`. |
| `transcriptions/TranscriptionOptionsMenu.tsx` | Copy text, Retranscribe and Options now retain their label tooltips when the pointer leaves a focused control. Chromium preview checked mixed input, tooltip bounds and Escape in both verified schemes at 360 × 380 and 800 × 600; Options still opens its menu and returns focus. Copy, export, deletion and actual retranscription were not executed. |
| `preview/PreviewRoot.tsx` | Preview-only toolbar tooltip, not shipped desktop UI. |

The `OpenRouterModelPicker` row is worth stating plainly. An expander that looks like a
select is not a menu, and giving it menu chrome would have been the redesign the
issue's scope boundaries rule out.

`ToneEditorDialog` dispatches to `ToneCreateWizard` or `ToneEditForm`, whose
`Dialog` elements are listed above; `ManualAddStyle` opens the editor but does
not itself render that dialog. `DialogTitleWithClose` is a shared title primitive,
not a surface of its own.

**Interactive-state coverage.** The table above records source-level naming and
icon findings, not an interactive-state audit. It does not establish that every
surface has been opened and exercised through loading, error, empty, disabled,
keyboard and dismissal states. Focus restoration for two dialogs is covered by
`apps/desktop/src/components/common/dialog-focus-restoration.test.tsx` (verified
by making each gain `disableRestoreFocus` and watching its case fail). The full
per-surface interactive audit required by issue #437 remains to be documented;
these source checks must not be treated as a substitute.
