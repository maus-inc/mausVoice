# Overlay interaction evidence

This record separates observed states from source inspection. It is not a claim
that the full issue #437 interaction audit is complete. The screenshot filenames
below refer to [the pinned capture directory](https://github.com/maus-inc/mausVoice/tree/d2f0d8b327ee3a70ffb355327c3fe0642668237f/docs/assets/437),
not files in the final tree. The pull request includes the before and after pairs.

**Theme-evidence limitation:** a later review found that setting the document's
colour-scheme attribute after the preview loads can be overwritten by the app's
own theme state. Some earlier browser scripts used that method, so a label of
"dark" in their logs alone does not prove a dark-mode visual check. The
settings-overview rows, home speed and heatmap interactions, History
Retranscribe tooltip, API-key Edit/Delete/Add flows, and isolated theme menu
were rechecked with `mui-mode` set before load and the resulting scheme and body
colour verified. Other checks using the earlier method need their rendered scheme
independently confirmed; do not count their dark-mode labels as evidence until
then. This does not affect captures where the actual dark rendering was
separately inspected.

## Desktop preview: default state and Escape

In Chromium, the populated desktop-preview scenario was opened at 1157 × 727,
with reduced motion and device scale factor 2. Each row below was opened from
its settings button. The dialog exposed a title through `aria-labelledby`,
Escape dismissed it, and focus returned to the opening button. Width and height
are CSS pixels. These are default-state observations, **not** verification of
all controls or states. In the AI transcription dialog, a preview native-API
error notification overlapped the lower-right part of the dialog, so that
screenshot cannot establish an unobscured visual inspection.

| Dialog | Width × height | Result |
| --- | --- | --- |
| Microphone settings | 600 × 663 | Named, Escape and focus return observed |
| Audio | 444 × 530 | Named, Escape and focus return observed |
| Dictation language | 480 × 324 | Named, Escape and focus return observed; its open select paper and rows both measured 12px |
| Text insertion options | 600 × 655 | Named, Escape and focus return observed |
| Keyboard shortcuts | 600 × 663 | Named, Escape and focus return observed |
| Edit profile | 444 × 445 | Named, Escape and focus return observed |
| AI transcription | 600 × 663 | Named, Escape and focus return observed; visual view partly obscured by preview error |
| AI post processing | 600 × 339 | Named, Escape and focus return observed |
| Assistant mode | 600 × 663 | Named, Escape and focus return observed |
| Style hotkeys | 600 × 663 | Named, Escape and focus return observed |
| Clear local data | 600 × 459 | Named, Escape and focus return observed; destructive action not executed |
| Delete account | 600 × 382 | Named, Escape and focus return observed; destructive action not executed |
| Diagnostics | 444 × 428 | Named, Escape and focus return observed |
| Multi-device | 600 × 663 | Named, Escape and focus return observed |

The first attempt to find app keybindings, shortcuts and profile by their presumed
labels failed; the actual labels on the settings page led to the observations
above. Change password was not exposed by this preview account, so it was not
inspected in this run. Other overlays and non-default states also remain
unverified; the source inventory is in `overlay-naming-and-icons.md`.

The fourteen settings dialogs in the table were also opened in both themes at
720 × 620 and at 900 × 650 with 125% CSS zoom (device scale factor 1). In each
of the 56 cases, Chromium measured the dialog paper inside the viewport, no
horizontal overflow on the paper, Escape dismissal, and focus returning to the
trigger. A selector initially failed to find Edit profile; rerunning it with the
actual Name row completed those four checks. This is a geometry and dismissal
matrix, not a visual or interaction audit of every nested control; CSS zoom is
not a native OS scaling test.

For Clear local data and Delete account, the preview kept the destructive button
disabled with an empty or incorrect confirmation phrase, enabled it for the
matching phrase, and Cancel dismissed the dialog and returned focus. The
operations themselves were not executed.

In Multi-device, Import invite opened a named nested dialog with Pair disabled
while the invite was empty. An invalid invite did not close the dialog; the
error notification was not inspected. Add device opened a named nested dialog.
Its Device role and Device platform selects exposed two options each and returned
focus after Escape. Saving an empty form displayed the required-fields message.
Escape closed each nested dialog and returned focus to its opening button. No
pairing or network operation was completed.

In the Audio dialog, keyboard arrows changed pill click volume from 35% to 40%
and dictation dim from 100% to 95%. Both values were retained after closing and
reopening the dialog in the preview session. Turning feedback off disabled only
the pill slider; turning it back on re-enabled it. This checks preview persistence,
not native audio output. The Add term dialog was opened in glossary and replacement
modes; Add was disabled while empty, and Escape dismissed it and restored focus.
A two-line glossary entry produced an “Add 2 terms” action and both values
appeared in dictionary inputs. In replacement mode, Add stayed disabled with
only an original term, became enabled when the replacement was filled, and the
submitted original appeared in the preview dictionary. These were mock-backend
interactions, not native persistence verification.

In Dictation language, ArrowDown opened the language list, and Add language added
a second combobox. In Edit profile, clearing the name left Save disabled. Keyboard
shortcuts was opened and its available rows inspected in the preview, but hotkey
capture and native global shortcuts were not exercised. In Text insertion options,
all six initial select controls lacked names despite adjacent visible labels.
The defaults, per-app selects and conditionally displayed typing-speed slider and
switch now have localized, app-specific names. Chromium verified the six initial
names, opened the default select with ArrowDown, selected simulated typing, and
used Space on Slack's default-speed switch to expose its named slider. The test
covers both paste and typing branches; this was a preview session, not verification
of native text insertion.

In the three AI dialogs, selecting API from the initial local/off state exposed
provider controls. The seeded OpenAI preview key reported that it could not be
decrypted and offered re-entry; Assistant mode additionally showed its iteration
and timeout controls. The transcription dialog initially showed device loading,
then the preview reported no devices. In the local transcription configuration,
ArrowDown opened both the empty processing-device list and the grouped model list;
Escape returned focus to each select. The Microphone select opened with Automatic
and the preview microphone and also returned focus after Escape. No physical device
was tested. No real provider key or model download was used, so successful
connection, saving, and native device paths remain unchecked.

On the History preview, the first Retranscribe dialog and Options menu both
opened, dismissed with Escape and returned focus to their trigger. In
Retranscribe, ArrowDown opened the named Style and Language lists (9 and 106
options); both papers measured 12px radius, the long language list scrolled, and
Escape closed each list with focus on its select. Transcription Details opened
from the Options menu and dismissed with Escape. Its inline final
transcript editor had an unnamed field, and Cancel removed the focused control,
leaving focus on the document body so Escape no longer reached the dialog. The
field now references its visible label; in Chromium it received focus on Edit,
Save was disabled when empty, and Cancel returned focus to Edit so Escape closed
the dialog. A regression test exercises the same focus and dismissal path. On
Styles, both
the Add Style and Polished options menus opened and restored focus on Escape;
New style opened the create wizard, and View full prompt opened the prompt dialog.
Both dialogs dismissed with Escape. In the Create style wizard, Next was disabled
until a name was entered, then disabled on Tune until a prompt was entered. The
review step stated that preview could not run without a provider and offered to
create without one. In the mock preview, Create added a custom style; its options
menu exposed Edit, View full prompt, Deselect and Delete. Edit opened a form with
Save changes disabled until the name changed. Escape on the dirty editor opened
Discard changes; Cancel returned to the editor and Discard closed it. This was a
mock-backend style creation, not native persistence verification. No
transcription, model download or destructive action was performed in those checks.
The History Import audio dialog was also opened at 720 × 620. Both named Style
and Language selects opened with ArrowDown, with 9 and 106 options respectively
and 12px papers. Escape returned focus to each select, then closed the dialog and
returned focus to Import audio. The native file chooser was not opened.

In AI post processing, Add another key exposed an inline provider form; Save was
disabled with empty fields. The provider select listed ten providers, and choosing
OpenAI Compatible exposed the base URL, optional key and `/v1` guidance. The
`/v1` switch was not associated with its visible label, and the help button's
name was hard-coded English. It is now named by the visible label; the help button
has a translated name, exposes the explanation as a description, and opens on
activation as well as focus. In Chromium, Space toggled the named switch, Enter
opened the help, and Escape closed it. A regression test covers the association,
change callback and help text. No real key was submitted. In AI post processing,
the seeded key's Delete key button opened a named confirmation dialog at 720 × 620. Escape closed the nested
dialog and returned focus to Delete key; deletion was not executed. On Home, the
theme menu exposed Light, Dark and System and returned
focus after Escape. Keyboard Tab reached the speed metric and opened its tooltip;
the heatmap's focusable region exposes a summary and the source also renders a
visually hidden daily-count list. Individual heatmap cells were not keyboard
navigated in this check.

## Permission parameters

The tool-parameter icon was hover-only. In a Chromium component harness using
production theme and an 800-character unbroken command, the previous tooltip's
513px-tall box started at y=-369 in a 360 × 380 viewport, hiding most of the
parameters. This is high priority because the parameters inform an approval
decision. The icon now opens a named, focusable, scrollable popover with a close
button. In light and dark at 360 × 380 and 800 × 600, the new paper stayed within
the viewport, had no horizontal overflow, scrolled to the end with the keyboard,
and returned focus on Escape. The smaller viewport's paper measured 328 × 284px
with 500px scroll height and 282px client height. Tests cover the parameter content,
reason omission, close button, Escape and focus return. These are component-harness
observations, not a native assistant-permission session. Before and after captures
are `tool-params-{old,new}-{light,dark}.png` under `docs/assets/437/`; the old
component was loaded from the previous PR head.

## Focusable checklist guidance

The getting-started information icons were source-inspected and found to be
non-focusable. They are now named buttons that show the guidance on activation
or focus and have a visible focus ring. In the populated desktop preview,
programmatic focus opened the tooltip and produced a 2px focus outline. The
regression test checks focus, activation and tooltip text; it does not test a
complete keyboard traversal. The captured frame is
`docs/assets/437/checklist-tooltip-keyboard.png`.

## Disabled slider and menu

In the desktop preview, switching interaction feedback off disabled the pill
click slider in both themes. Before the last change, its dark thumb border used
the low-contrast rail colour and was difficult to locate. It now retains the
accent ring at 0.7 opacity; Chromium reported `rgb(107, 103, 96)` in light and
`rgb(196, 192, 184)` in dark before opacity is composited. Captures from the
same preview and viewport, immediately before and after this change, are
`audio-disabled-before-ring-{light,dark}.png` and
`audio-disabled-current-{light,dark}.png` in `docs/assets/437/`.
`menu-current-{light,dark}.png` show the current open dictation-language menu;
in both schemes Chromium reported 12px for the paper and the first option.
A context menu opened over the Add term dialog in the preview; Chromium reported
`1399` for its paper and portal wrapper and `1300` for the dialog's modal root.
The comparison with the MUI snackbar band is asserted in the component test;
no overlapping notification was exercised in that browser check.

A reduced-motion dark recording shows opening Audio, dragging pill volume from
35% to 30%, and switching feedback off. The 12-frame inspection sheet showed
the cursor on each intended control and the disabled value at the end; captions
matched the three actions. The capture validator passed its motion, length,
caption-presence and three click-position checks, with OCR skipped because
Tesseract was unavailable. The preview-only eye control remains in the
background, outside the dialog; the clip does not demonstrate native audio.

## Model picker component harness

A temporary Chromium harness rendered the actual `FreeSoloModelAutocomplete`
with the production theme and three fixture models. The popup paper measured
14px in both schemes; ArrowDown and Enter selected the first model. This isolates
the shared component and does not exercise network-backed provider state or
its surrounding dialog.

## Shared context-menu keyboard focus model (2026-12-05)

Source tracing found five row-level `useContextMenu` call sites: conversation
rows, chat messages, dictionary rows, transcription rows, and manual-style rows.
The app-wide `ContextMenuProvider` also owns the clipboard menu for editable
text. These are distinct triggers and action sets that all render the shared
`ContextMenuSurface`; row-specific labels and destructive consequences remain
unverified in live desktop routes.

A focused regression exposed a duplicated keyboard focus model in the shared
surface: the menu paper took DOM focus and announced its active row through
`aria-activedescendant`, but MUI `ListItemButton` left each `role="menuitem"`
with `tabindex="0"`. The rows therefore also entered the page's sequential Tab
order even though arrow navigation is managed from the menu container. The
regression first observed a rendered menu item at `tabindex="0"`; its fix sets
all action rows to `tabindex="-1"`, retaining DOM focus on the menu and its
existing active-descendant arrow model. The six focused context-menu suites passed 29 tests on 2026-12-05; they assert
the rendered attribute and cover arrow activation, disabled items, Escape, Tab
dismissal/focus return, scroll reveal, and edge positioning.

This is shared-component/jsdom behavior evidence, not a Chromium visual check
of each caller, actual Tab key movement in a native WebView, pointer/right-click
behavior on all row types, screen-reader announcement testing, or confirmation
of each caller's conditional/disabled action set. Keep the individual runtime
instances and their visual/task audits open; do not treat the shared keyboard
fix as completion of the context-menu inventory.

## Shared confirmation and GPU migration dialogs

A temporary Chromium component harness rendered the production theme and the
actual `ConfirmDialog` and `GpuMigrationDialog`. In light and dark at 360 × 380
and 800 × 600, both papers stayed inside the viewport without horizontal paper
overflow. Enter opened each from a focused button. Escape closed it and returned
focus to that button. With the confirmation callback held busy, both actions were
unavailable, the Confirm label remained present with `aria-busy`, a progress bar was
present, and Escape did not dismiss the dialog. This tests the shared component,
not every caller or a real GPU migration. The external download link was not opened.

A later Chromium preview check of the actual style-row confirmation held a
synthetic delete request, then rejected it without executing a delete. Previously,
native disabling moved keyboard focus to the unnamed dialog container. The shared
confirmation now keeps busy actions focusable with `aria-disabled`, guards their
handlers, retains Escape blocking, and provides a visible focus outline; the tone
editor no longer independently disables its busy confirmation action. At 360 × 380
and 800 × 600 in both themes, focus remained on Delete, repeat Enter did not start
another request, Escape did not close the dialog, and focus remained on Delete
after the simulated failure. At the small size, Chromium computed a 2px focus
outline in both themes. Seven focused suites passed 72 tests, including caller
handlers and an independently disabled action. This is a mocked preview check,
not native, screen-reader, persistence, or exhaustive caller verification.

A separate temporary fixture rendered the actual shared confirmation and theme
in Linux MiniBrowser/WebKitGTK 2.50.6 at a 447 × 442 content viewport. With the
window genuinely focused, Tab then Enter held a synthetic action busy in both
themes at CSS zoom 1 and 2. Focus stayed on Delete with `aria-disabled` and
`aria-busy`, a computed 2px focus outline was visible, repeat Enter did not
invoke a second action, Escape did not close the dialog, and focus remained on
Delete when the synthetic action settled. An initial outline check failed
because the headless X window itself was not focused (`document.hasFocus()` was
false); focusing the automation window restored the `:focus-visible` state.
This is a component fixture, not a production caller, native WKWebView, OS
scaling, screen-reader or durable-operation test.

The conditional header entry was also checked in the desktop preview by
intercepting the preview Tauri app shim's identifier and returning a synthetic
`com.mausvoice.gpu` value. In both schemes at 360 × 380 and 800 × 600, the
actual header button opened the named migration dialog; the paper fit without
horizontal overflow, and Escape returned focus to that button. At 360 × 380 the
paper measured 296 × 316px. This exercises the real conditional header path
with a mocked build identifier, not a GPU build or the external download.

## WebKitGTK preview of Audio

A Debian WebKitGTK MiniBrowser rendered the desktop preview under Xvfb. This was
not the Tauri application or a physical audio test. In light mode, the Audio
slider's hover halo was visible in WebKitGTK. Clicking the pill slider changed
its readout from 35% to 20%, and clicking the dim slider changed 100% to 50%.
Turning interaction feedback off dimmed the pill slider while the dim slider
remained enabled. Closing and reopening Audio retained both values and the off
state in the preview session. Cropped captures are
`audio-webkit-{hover,adjusted,disabled,reopened}.png` in `docs/assets/437/`.
In dark mode the disabled pill thumb and enabled hover halo remained visible.
After clicking each thumb to focus it, Right changed pill volume from 20% to
25%, and Left changed dim from 50% to 45%; the focused dim thumb showed its
ring. Captures are `audio-webkit-dark-{disabled,hover,keys}.png`. This did not
check native audio output. The sysroot archive passed its manifest checksum.
The full vendor manifest failed on four font-configuration symlinks against the host files;
a subsequent isolated-root check passed after supplying targets matching the manifest. This
is not a verification of the host-resolved toolchain used in the earlier native tests.

The same WebKitGTK preview opened Add term in dark mode. The empty glossary
form showed a disabled Add action. Switching to replacement displayed the two
fields and kept Add disabled; Escape closed the dialog. The frames are
`add-term-webkit-dark-{glossary,replacement}.png` in `docs/assets/437/`. This
check did not submit a term or measure the accessibility tree.

## Long unbroken dialog content

A Chromium component harness opened Change password with a long fixture email
at 360 × 380. The dialog paper fit, but its content measured 514px scroll width
against 294px client width and clipped the address. This was missed by the
paper-only geometry matrix. `MuiDialogContent` now allows long words to wrap,
which also covers other dialog bodies that contain user-provided identifiers.
In light and dark, the same content measured 294px by 294px after the change.
Scrolling the shorter viewport exposed the full address. Escape still closed
this fixture dialog and returned focus. The before images simulate the old rule
by setting `overflow-wrap: normal` on the same component; the after images use
the shared theme. Files are `password-overflow-{before,after}-{light,dark}.png`
and `password-overflow-after-scrolled-dark.png` in `docs/assets/437/`.

An initial attempt put wrapping on the whole dialog paper. At 360px it split the
Cancel action across lines, so the rule was narrowed to the content slot. The
check did not send a reset email or test every dialog's long-content state.

## Information button feedback

CodeRabbit identified missing pointer feedback on the tool-parameters and
checklist guidance buttons. Both now use the same hover and pressed states.
In Chromium, each button changed from transparent to the theme's hover colour,
then to its selected colour and 0.94 scale while pressed. The checks covered
light and dark with reduced motion. Component tests check that both buttons emit
hover and active rules and retain their keyboard and disclosure behavior.

After the wrapping change, the Chromium settings matrix was repeated serially:
13 dialogs passed geometry, Escape and focus checks at both themes and both
viewport/zoom cases (52 combinations). The profile case used a separate corrected
locator and passed all four combinations. CSS zoom does not establish native OS
scaling behavior.

## API key card keyboard follow-up

At 720 × 620 in both Chromium colour schemes, keyboard modality followed by
focus on the seeded key's Edit and Delete buttons showed the respective
tooltips. The earlier programmatic-focus-only check did not enable keyboard
modality, and does not establish a keyboard tooltip failure. Likewise, History's
Retranscribe tooltip appeared on keyboard-modality focus, Escape dismissed it,
and focus remained on the button in both schemes.

Enter on Edit key opened the inline form; its warning and name/key fields were
visible, Test was disabled for the unreadable fixture, and Cancel returned the
card. Add another key opened an empty form with Save disabled, and Cancel
returned the add button. Neither operation submitted a key or contacted a real
provider. However, after Cancel removed either inline form, Chromium left focus
on the dialog container or document body rather than the control that opened
it. The forms now focus their first field when opened and return focus to the
specific Edit, Re-enter, Add API key or Add another key trigger on Cancel.
Chromium confirmed the Edit and Add another key paths in both schemes; component
tests cover both edit entry points and the empty and populated add paths.
Saving a renamed preview key also left focus on the dialog container. After the
fix, the mock preview returned focus to Edit key in both schemes. In Chromium at
720 × 620, adding a synthetic Groq key displayed the new preview card and returned
focus to Add another key in both schemes. Deferred-save tests cover focus
restoration for edit and add, and verify that a user who moves
to another control is not pulled back. They also verify that a late save cannot
close a newer editor, including a reopened editor for the same key. Rejected
mock saves in both forms leave Save enabled for retry and return focus to it,
unless the user has moved focus elsewhere. Real provider failure, persistence
and native Tauri focus remain unverified.

## Per-app paste keybind menu

A temporary Chromium harness rendered the real `AppStylingRow` with a long
fixture application name and the production theme. In both schemes at 360 × 380,
keyboard Enter opened its named options menu. The help and all three choices
were visible; the menu measured 280px wide with no horizontal content overflow
and stayed within the viewport. Escape closed it and returned focus to the
options button. No shortcut was changed, and native persistence was not tested.

## Tutorial coach marks

A Chromium component harness rendered the two guidance strings used by the
tutorial, one visible at a time. Before the fix, both the visible and
opacity-hidden messages appeared together in the accessibility tree in light
and dark, including after toggling the visible state. `BouncyTooltip` now marks
inactive guidance hidden from assistive technology while preserving its exit
animation. After the fix, the accessibility tree contained only the active
message in each state and both schemes. A component test covers hidden, shown
and hidden again. This does not exercise the real onboarding or dictation flow.

## Overflow text keyboard finding

A Chromium component harness constrained `OverflowTypography` to 120px with a
long tool-status fixture. In both schemes the full paragraph remained in the
accessibility tree, and pointer hover revealed the full tooltip. With the
pointer away, Tab skipped the clipped text and moved directly to the following
button; the tooltip did not open. Clipped standalone text now has a visible
keyboard focus target. Interactive `ListTile` rows instead open their title's
tooltip when the row receives focus, without adding a nested tab stop. In both
schemes at 360 × 380, Tab opened each tooltip in turn, Escape dismissed each,
and the next Tab reached the following button. The accessibility tree retained
the complete text. A component test covers overflow appearing and clearing,
row focus, Escape and the absence of a nested tab stop. Removing either the
standalone tab stop or row-focus disclosure made that test fail; restoring each
made it pass. Pointer hover still revealed the text after the fix. Native Tauri
and actual chat/list routes remain unverified.

## Remote status tooltips

A Chromium component harness rendered both remote status chips with a fixture
target. At 800 × 600 in light and dark, hover revealed the target and receiver
explanations, but Tab skipped both chips and their detailed status was not
available in the accessibility tree. The visible chips now accept keyboard
focus, show a 2px focus ring and expose their explanations as descriptions.
In both schemes, Tab reached each chip, its tooltip appeared, Escape dismissed
it, and the next Tab reached the following button. A component test covers both
descriptions and Escape. The chips remain hidden at the existing extra-small
breakpoint; actual pairing and routing were not exercised.

## Managed dictionary and style status

The organization-managed badges in dictionary rows, manual style rows and the
style dialog were disabled or non-focusable, leaving their explanations available
only on hover. They now use named status buttons that open the explanation on
focus or click. At 360 × 380 in Chromium component fixtures, each showed a
2px keyboard focus outline and the explanation in light and dark; Escape closed
the tooltip while retaining focus. In the style dialog, the first Escape now
closes only the tooltip rather than also dismissing the dialog; the second
Escape dismisses the dialog. The dialog remains named by the style title, not
the status button. Tests cover the dictionary button, dialog naming and the two
Escape presses. These checks do not establish native Tauri behavior or actual
organization provisioning.

In the manual style menu, the managed and last-selected restrictions were also
attached only to icons. They are now visible in the relevant item's supporting
text. In the style selector, the global-style edit restriction is visible in
its option. Chromium fixtures at 360 × 380 in both schemes confirmed menu item
keyboard focus, visible explanation text, no horizontal overflow and Escape
focus return. Component tests cover both descriptions and selected state. Real
organization-managed styles and actual selection persistence remain unverified.

The `/v1` provider help uses the same nested-tooltip interaction. In a
Chromium dialog fixture at 360 × 380, Escape previously closed the help and
its containing dialog together. In both schemes it now closes the tooltip first
and leaves focus on the help button; a second Escape closes the dialog. A
component test checks the two distinct close events. The actual provider and
native Tauri flow remain unverified.

## Activity heatmap keyboard access

The home preview's per-day tooltip previously required a pointer. A visually
hidden list exposed daily counts to screen readers but did not let a sighted
keyboard user inspect an individual day. The existing focusable heatmap viewport
now starts on today and exposes its count in the tooltip and a live region.
Arrow keys move by day or week, Home and End go to the boundaries, and Escape
closes the tooltip without moving focus. The viewport scrolls horizontally to
keep the selected cell visible. The keyboard instruction is visible while a
keyboard selection is active and is available as the viewport's accessible
description; individual cells remain out of the tab order. Moving the pointer
to another cell returns control to the original hover tooltips.

In the Chromium home preview, both schemes at 360 × 380 and 800 × 600 showed
today's value on focus, moved to the preceding day and week, scrolled from the
last week to the first and back with Home and End, and dismissed with Escape.
The component tests cover keyboard values, boundaries, pointer handoff, touch,
reduced motion and future-day suppression. This is browser-preview evidence,
not native Tauri or physical screen-reader verification.

## API-key failed-save focus

The earlier failed-save focus guard correctly left focus on controls outside the
editor, but also treated any focus inside the form as a fallback. In an OpenAI
Compatible editor the `/v1` help button remains operable while Save is pending.
If a user moved there, a failed save stole focus back to Save. The guard now
restores Save only when Save held focus at submission and focus remains there
or has fallen back to the dialog or body. Focus on the help button is preserved.
The existing return-to-trigger behavior after a successful save is unchanged.

A deferred-rejection component test failed before the fix and passes after it;
the existing retry and outside-focus tests still pass. A Chromium preview used
an optional-key synthetic provider and an injected delayed rejection, without a
real network request. At 360 × 380 and 800 × 600 in verified light and dark,
Save was enabled again after failure and focus remained on help. At 360 × 380,
the pre-fix check instead returned focus to Save and closed the help tooltip.
Screenshots were inspected in both sizes and schemes. The injection and test key
were removed; this does not verify a native save failure.

[Before](https://github.com/maus-inc/mausVoice/raw/60b51211e02612719cf82bc2405f1e9cb37765a1/docs/assets/437/key-help-before.png)
and [after](https://github.com/maus-inc/mausVoice/raw/60b51211e02612719cf82bc2405f1e9cb37765a1/docs/assets/437/key-help-after.png)
show the focused control and tooltip in dark at 360 × 380; [light after](https://github.com/maus-inc/mausVoice/raw/60b51211e02612719cf82bc2405f1e9cb37765a1/docs/assets/437/key-help-light.png)
shows 800 × 600. The [preview GIF](../assets/437-api-key-focus/failed-save-help.gif)
uses a temporary synthetic provider and delayed rejection: help stays open as
Save becomes available again. The capture passed with a warning for a 3.7-second
static wait; sampled frames, named stills and subtitle strip were inspected.
The rejection was logged in the capture console as expected. The GIF shows the
visible help state; the focused-element check is from the separate browser probe.

## Local transcription menus

In AI and models → AI transcription → Local, MUI exposed the three model group
headings as options even though they cannot be chosen. The headings are now
hidden from the accessibility tree; model names remain available as options.
They no longer stick over one another while the menu scrolls, and long headings
and option descriptions wrap. At 360 × 380, the model list's scroll width fell
from 389px to its 326px client width. A component test failed on the original
false options and passed with the headings hidden.

A synthetic 90-character unbroken GPU device name exposed the same overflow in
the processing-device menu. Its device name now truncates visually while the
CPU/GPU suffix stays visible and the full name remains in the DOM. At 360 × 380
the list's scroll width fell from 1,446px to its 326px client width. In verified
light and dark Chromium at 360 × 380 and 800 × 600, Home and End reached the
first and last real model choices, and Escape returned focus to each select.
With two devices injected into the browser-preview store, End and Enter selected
the synthetic GPU and the select showed its name and GPU suffix. Native device
discovery and model download, durable selection and screen-reader announcements
remain unverified; the browser preview reported that its native sidecar cannot
start. Selection and menu geometry were checked after dismissing those errors.

Pinned at `afd58c8d5f0f211ec3cb594870d6bea9f4707164`:

- [Model menu before](https://github.com/maus-inc/mausVoice/raw/afd58c8d5f0f211ec3cb594870d6bea9f4707164/docs/assets/437/before-dark-360.png) and [after](https://github.com/maus-inc/mausVoice/raw/afd58c8d5f0f211ec3cb594870d6bea9f4707164/docs/assets/437/after-dark-360.png), dark at 360 × 380.
- [Device menu before](https://github.com/maus-inc/mausVoice/raw/afd58c8d5f0f211ec3cb594870d6bea9f4707164/docs/assets/437/device-before-light-800.png) and [after](https://github.com/maus-inc/mausVoice/raw/afd58c8d5f0f211ec3cb594870d6bea9f4707164/docs/assets/437/device-after-light-800.png), light at 800 × 600, with synthetic devices. The before image also shows the native-sidecar preview error.
- [Model menu GIF](https://github.com/maus-inc/mausVoice/raw/afd58c8d5f0f211ec3cb594870d6bea9f4707164/docs/assets/437/transcription-model-menu.gif) shows opening the real preview dialog, native-sidecar errors, dismissing those errors, keyboard Home/End, and Escape. Validation passed and sampled frames, captions and state screenshots were inspected. No model was downloaded or selected.
- [Device menu GIF](https://github.com/maus-inc/mausVoice/raw/a7bc797c2cf5a55e9b46f42c3e4d09e12294504a/docs/assets/437/transcription-device-menu.gif) shows selecting the long GPU name and dismissing the menu. It uses a temporary, clearly labelled button to inject synthetic devices and suppresses model-status refresh for the capture; neither fixture change ships. Five pointer targets, captions and motion passed validation, and sampled frames, captions and state screenshots were inspected. This does not prove native discovery or persistence.

## Microphone selector

In the Dictation → Microphone settings browser preview, the separator inside
`Select` was exposed as a blank option by MUI. It is now hidden from assistive
technology; a focused component regression first failed on the blank option and
then passed. A synthetic device name with 90 unbroken characters also made the
menu scroll horizontally and expanded the selected field beyond the visible
content area. The name now truncates visually while the full text remains in the
option and selected DOM. At 360 × 380 the menu's scroll width fell from 1,444px
to its 326px client width. The full name is still used as the preference key.

In verified light and dark Chromium at 360 × 380 and 800 × 600, keyboard Space
opened the menu, Escape returned focus, and Home, ArrowDown and Enter selected
the synthetic long-name device. Screenshots of both sizes and schemes were
inspected. This checks the preview state only: real device discovery, screen
reader announcements and native persistence were not exercised. The long-name
fixture replaced preview device data temporarily and was removed after capture.

Pinned at `e17c975607d2663fb3d23a12ac3771025047c390`:

- [Narrow selected value before](https://github.com/maus-inc/mausVoice/raw/e17c975607d2663fb3d23a12ac3771025047c390/docs/assets/437/before-selected-dark.png) and [after](https://github.com/maus-inc/mausVoice/raw/e17c975607d2663fb3d23a12ac3771025047c390/docs/assets/437/after-selected-dark.png), dark at 360 × 380.
- [Open menu before](https://github.com/maus-inc/mausVoice/raw/e17c975607d2663fb3d23a12ac3771025047c390/docs/assets/437/before-menu-light.png) and [after](https://github.com/maus-inc/mausVoice/raw/e17c975607d2663fb3d23a12ac3771025047c390/docs/assets/437/after-menu-light.png), light at 800 × 600.
- [Selection GIF](https://github.com/maus-inc/mausVoice/raw/e17c975607d2663fb3d23a12ac3771025047c390/docs/assets/437/microphone-select.gif) uses a synthetic device in the browser preview. All four pointer targets, captions and motion checks passed validation; the sampled frames, captions and state screenshots were inspected. It shows a draft selection, not a durable save.

## Multi-device active receiver selector

The sender section's receiver select had no accessible name. With two synthetic
paired receivers in the Chromium preview, its 180px control also left only 50px
for the title and description at 360 × 380. The title wrapped within words and
most of the description fell below the short viewport. The select now has the
localized name “Active receiver”; its row stacks on narrow windows and remains
side by side at larger sizes. The control is bounded at larger sizes so a long
receiver name cannot consume the description's width. Menu options retain their
full accessible text while visually truncating long names; the selected device's
name and ID can wrap in its details.

Chromium checked verified light and dark schemes at 360 × 380 and 800 × 600
with two synthetic receivers. Space opened the named select, Escape returned
focus, and ArrowDown and Enter selected the other receiver and updated its
preview details. The long-name check used a 90-character unbroken suffix: at
800 × 600 the original row stretched to 1,460px and squeezed its description
to 11px; after the fix the control measured 180px and the description 354px.
The short-window row became a 246px-wide column. Both themes and sizes were
inspected, including the long-name menu. A component test first failed on the
missing name, then passed and confirms the full long name remains in the menu.
These checks did not pair real devices, send a transport test, or establish
native Tauri or durable settings behavior.

The captures are pinned at commit `1d1c00f077a733959f416420fe7f058e07a5ddd8`:

- [Light before](https://github.com/maus-inc/mausVoice/raw/1d1c00f077a733959f416420fe7f058e07a5ddd8/docs/assets/437/active-receiver-before-light.png) and [after](https://github.com/maus-inc/mausVoice/raw/1d1c00f077a733959f416420fe7f058e07a5ddd8/docs/assets/437/active-receiver-after-light.png), 360 × 380.
- [Dark before](https://github.com/maus-inc/mausVoice/raw/1d1c00f077a733959f416420fe7f058e07a5ddd8/docs/assets/437/active-receiver-before-dark.png) and [after](https://github.com/maus-inc/mausVoice/raw/1d1c00f077a733959f416420fe7f058e07a5ddd8/docs/assets/437/active-receiver-after-dark.png), 360 × 380.
- [Long name after](https://github.com/maus-inc/mausVoice/raw/1d1c00f077a733959f416420fe7f058e07a5ddd8/docs/assets/437/active-receiver-long-dark.png), 800 × 600.
- [Receiver selection GIF](https://github.com/maus-inc/mausVoice/raw/1d1c00f077a733959f416420fe7f058e07a5ddd8/docs/assets/437/active-receiver-picker.gif), a 9.1-second isolated browser fixture with synthetic devices. The validator passed motion, captions and all three click-position checks; the sampled frames, subtitle strip and named screenshots were inspected. The fixture does not represent a native connection.

## Settings row selects

A source search found three current `SettingSelect` consumers: Dictation
language on the Dictation page, and Pill position modifier and Loading indicator
on the Appearance page. In Chromium preview, each exposed a distinct accessible
name and opened with Space. At 360 × 380 and 800 × 600 in both verified colour
schemes, Escape closed the menu and returned focus; ArrowDown and Enter selected
the next option and updated the preview control. Pointer selection also updated
each control and returned focus at 360 × 380 in both schemes. In the short
window, Home and End reached the first and last options; the long language menu
scrolled its paper to reveal the last item. The three short-window dark captures,
the short-window light language capture, and two larger light captures were
visually inspected. The preview's floating eye control overlaps the lower-right
edge of some menus, so those pictures do not establish an unobscured native view.
The indicator used reduced-motion still previews. These are preview interactions,
not evidence of native pill behavior, durable writes, every locale, or every
other direct select in settings.

## Theme selection menu

The title-bar theme selector was not present in the browser preview route. In a
Chromium component fixture its menu paper rendered at 28px radius and its rows
at 21px because the numeric `sx` values were multiplied by the shape token.
Both now use the 12px menu rung. In both schemes Enter opened Light, Dark and
System; Escape returned focus to the trigger. The trigger now exposes its menu
and expanded state, and the choices expose their checked state as menu radios.
Tests check the rendered radii and that selecting Dark updates the checked
choice. A repeat with the scheme verified before interaction covered 360 × 380
and 800 × 600 in both schemes: the checked item matched the selected mode,
paper and row radii were 12px, and Escape restored focus. The dark short-window
and light larger-window screenshots were inspected. The native title bar and
persistence across restart were not exercised by this fixture.

## OpenRouter provider routing

In a Chromium fixture with two expanded routing cards and synthetic providers,
the Add provider selects previously shared a fixed label ID. Each select now
has its own label. At 360 × 380 in both schemes, the second select opened its
two options inside the viewport and Escape returned focus to the select.
Loading and error/retry rendering are covered by component tests; live provider
loading and persistence have not been exercised.

A deferred-write component test also reproduced a keyboard race: the routing
paper blocked pointer events while saving, but a checkbox followed by a radio
activation started two concurrent writes. A synchronous guard now prevents a
second write, including two activations before React rerenders. The paper exposes
busy and disabled state without disabling the focused control, and the guard is
released after success or failure. Tests cover the concurrent attempts, focus,
and retry after rejection. A localized inline alert reports failures, including
write-gate failures that can occur before the API-key action reports an error.
Real provider failures remain unverified.

## OpenAI-compatible model picker timeout

A code inspection of the picker found that its probe deadline was cleared after
availability succeeded, before the separate model-list request finished. A
stalled second request therefore left an enabled, empty picker and prevented
retries indefinitely. The deadline now covers both requests; availability is
shown only after the list arrives. A fake-timer regression test failed before
the change and now verifies that a stalled listing is aborted, manual entry is
shown, retry starts, and a late listing cannot replace the newer state. This is
component-test evidence, not a visual inspection or live server verification.

A Chromium component fixture substituted synthetic availability and model-list
responses for a live endpoint. At 360 × 380 in both schemes, the initial
checking status appeared; a successful response exposed two options in a 14px
paper contained by the viewport. Escape closed the list while retaining focus
and leaving the dialog open. Reopening, moving to the first option with the
arrow key and pressing Enter selected it; a subsequent Escape closed the dialog.
An unavailable response exposed the manual model-name field, accepted typed
input and allowed Escape to dismiss the dialog. These checks do not establish
real endpoint behavior, durable selection or native Tauri behavior.

## Multi-device save and pairing

In the Chromium desktop preview at 360 × 380, a synthetic receiver could be
added and renamed in both schemes. The edit dialog populated its existing
fields, and Escape returned focus to Edit. Selecting Sender changed the address
to optional; the empty form reported the sender-specific required fields, and a
sender without an address was accepted. The preview writes to an in-memory
fixture; it does not prove that a real device was paired or that the record
survives restart.

A deferred-write test found that pressing Save twice before a render started two
manual pairing writes. The import-invite handler had the same timing gap because
its busy state was updated only on the next render. Both handlers now guard the
operation synchronously. While either operation is pending, the dialog exposes
busy state, prevents dismissal, keeps the submit button focused, and prevents
changes to the form. On rejection the entered values remain available for retry.
Tests cover repeated activation, Escape, failure and successful retry. Replacing
the invite guard with the previous state-only check made the duplicate-write test
fail; restoring it made the test pass.

A separate same-tick component test sent two transport tests before the busy
state rendered. A synchronous guard now limits it to one and releases after a
failure so the user can retry; the test failed before the guard and passed after.
Two quick receiver-switch activations in the component fixture started one
receiver and no stop; this observation did not reproduce a receiver race. These
checks use mocked transport rather than a physical remote device. A later
same-tick Apply test did reproduce two port writes before the busy render. The
receiver operations now share a synchronous guard; the test fails without it
and passes after failure and retry with it.

The port field accepted 65536 and saved it; it could then pass it to a native command whose
port is a 16-bit integer. The component test reproduces the unwanted save; the
field now rejects values above 65535, leaves the entered value intact and shows
the translated range error. The boundary value 65535 still reaches the mocked
save. A real bind, port conflict and recovery after a failed restart have not
been exercised.

A mocked failure probe found that applying a new port saved, stopped and then
started in that order, with no compensation when the new listener failed. The
failure path now attempts to restore the previous preference and, if a restart
was attempted, the prior listener. A failed initial preference write is also
followed by a compensating write, because a failed response can follow a durable
write. It reports restoration only if the necessary recovery operations succeed;
otherwise it tells the user to check the receiver and saved port. It
does not start a replacement after local-data clear is requested. Component tests
cover successful recovery including an auto-assigned old port, an initial save
failure after a synthetic write, a stop response failure with the old listener
still active, failed preference rollback, failed or wrong-port listener restoration,
and a clear before or during rollback. They reproduce the
old missing recovery and use synthetic operations, not real sockets or durable
writes. Native stop signals listener shutdown asynchronously, so a real bind
conflict and recovery (including the old port being briefly unavailable) remain
unverified; the error path explicitly reports unsuccessful restoration.

A Chromium component fixture delayed the manual write and injected a failure.
At 360 × 380 in both schemes, a second Enter did not start another write, Escape
did not close the dialog, Save retained focus, and the disabled fields and busy
state were visible. After failure the button retained focus and a retry succeeded.
This fixture does not establish native pairing or durable storage. The
[light](https://github.com/maus-inc/mausVoice/raw/c486d60c422a34b7406367001872829aca9c28da/docs/assets/437/multi-save-busy-light.png)
and [dark](https://github.com/maus-inc/mausVoice/raw/c486d60c422a34b7406367001872829aca9c28da/docs/assets/437/multi-save-busy-dark.png)
captures show the pending state at 720 × 620.

## Ollama model picker

The Ollama picker shares the free-solo overlay but has its own connection and
model-list requests. A deferred-list test found that it previously enabled an
empty picker after the availability request answered, before its model list
arrived. It now keeps the checking state until both requests succeed. A second
test covers a timed-out list, abort, error, retry and a late result that must not
replace the newer options.

In a Chromium component fixture at 360 × 380 in both schemes, synthetic
availability succeeded while the list remained pending. Checking stayed visible
until the list arrived. Arrow keys opened and selected a model, and Escape first
closed the list with focus retained, then closed the dialog. A synthetic failed
connection showed its error. No live Ollama connection or restart persistence
was tested.

## API-key save concurrency

Component tests reproduced two add writes and two edit writes when Save was
activated twice before React rendered its disabled state. Each form now guards
the operation synchronously and releases the guard on completion or rejection.
The regression cases fail without the guards and pass with them; existing
rejection tests also retry successfully. These mocked writes do not establish
live provider or native persistence behavior.

A separate partial-write path was found by tracing the create flow: a key was
inserted before its optional transcription model was updated. If the second
write failed, the form stayed open and a retry generated a second key. Creation
now sends the model with the insert instead. The component regression fails on
the old two-write implementation; the preview transport regression also failed
before it preserved the model. Neither test establishes native restart
persistence or a live provider connection.

## Conditional system dialogs

A Chromium component fixture opened the actual Changelog, Update, Elevation
Declined and Permissions dialogs in both schemes at 360 × 380 and 800 × 600.
The papers stayed within the viewport with no horizontal paper overflow. A
synthetic unavailable changelog showed an error and Retry; Escape closed it and
returned focus to its fixture trigger. A synthetic ready update showed release
notes and actions; Escape closed it and returned focus. The elevation dialog
focused Launch normally on opening; Escape closed it and restored fixture
focus. The permissions fixture showed a denied microphone and authorized
accessibility state. Escape did not close it, consistent with its blocking
permission gate. These checks did not install an update, open external links,
request permissions or exercise Windows elevation. Loading, successful release
history and other updater/permission states were not visually checked in that first pass.

A separate Chromium fixture supplied an eligible existing user to the actual
feature-release gate. In both schemes at 360 × 380 and 800 × 600, keyboard
activation of Next traversed the three non-community pages; each paper stayed
within the viewport without horizontal paper overflow. Escape did not dismiss
the wizard. A subsequent fixture inspection found that the practice textarea
had only a placeholder, which disappears when filled. It now references the
visible instruction as its accessible name. A regression test failed before the
association and passes with typed text. In both schemes at those same sizes,
Chromium reached the named textarea, entered synthetic text, and the Got it
button closed the fixture dialog. This confirms only the preview session state;
the community-only processor page, hotkey capture, dictation and durable
feature-seen state remain unverified.

## Changelog short-window action

A subsequent Chromium fixture drove an HTTP 503 response, keyboard Retry,
loading skeleton and a synthetic successful release with a long unbroken note.
In both schemes, the 360 × 380 fullscreen dialog's Close button previously
extended from y=361 to y=403, below the 380px viewport. At 800 × 300 its bottom
was y=435, below the paper's y=268 bottom. The fixed 280px content minimum
prevented the flex item from shrinking and pushed the actions out of view.
Removing that minimum lets the content scroll while keeping the action visible.
After the change the button ended at y=363 and y=251 respectively; content had
no horizontal overflow, and keyboard activation of Close returned focus. At
800 × 600 the content and action geometry was unchanged. A component test
fails with the old minimum and checks the shrinkable style; it is not a browser
geometry test. The before captures apply the old minimum to the same component;
the after captures use the new style. Both themes were inspected at 360 × 380:
[light before](https://github.com/maus-inc/mausVoice/raw/eebb2a124a50a350b55f0e8eee085b9aa0d54c06/docs/assets/437/changelog-before-light-360x380.png),
[light after](https://github.com/maus-inc/mausVoice/raw/eebb2a124a50a350b55f0e8eee085b9aa0d54c06/docs/assets/437/changelog-after-light-360x380.png),
[dark before](https://github.com/maus-inc/mausVoice/raw/eebb2a124a50a350b55f0e8eee085b9aa0d54c06/docs/assets/437/changelog-before-dark-360x380.png),
[dark after](https://github.com/maus-inc/mausVoice/raw/eebb2a124a50a350b55f0e8eee085b9aa0d54c06/docs/assets/437/changelog-after-dark-360x380.png).
The fixture did not contact GitHub or open the external release link; native
Tauri behavior remains unverified.

With a longer release note, PageDown from the initially focused dialog did not
scroll the content, and Tab jumped to a link at the end of the note. The content
is now a named keyboard-focusable region with a visible focus outline. In the
Chromium fixture at 360 × 380, Tab focused the region and PageDown moved its
scroll position from 0 to 208px in both schemes; Escape closed the dialog and
returned focus. The component test failed before the focus target was added.
Native screen-reader and Tauri interactions remain unverified.

## Settings action containment in a short window

A Chromium browser-preview pass at 360 × 380 measured the dialog paper and
footer-button rectangles in both color schemes. Microphone, Audio, Multiple
languages, Text insertion, Assistant mode, Hotkey shortcuts, Style hotkeys,
Name, Clear local data, Delete account, Diagnostics and Multi-device kept their
footer buttons inside their papers. AI transcription and AI post processing
also kept Done inside the paper; Escape closed each and returned focus to its
trigger in both schemes. The initial name-based probe missed those two triggers:
in the preview their accessible text starts with the current value, followed by
an explanation naming the task. A second probe selected their stable setting
IDs instead. All measurements cover the initial preview states only, not every
loading, error, translation or nested-dialog state, and do not establish native
Tauri behavior or successful persistence.

## Email sign-up dialog

A Chromium component fixture opened the onboarding email dialog using the real
form and preview state. Its two password visibility icons were unnamed and
removed from the tab order. The shared controls now have distinct localized
names and expose their pressed state; the same correction applies to the sign-in
form. Before the fix, the component test failed on the missing names; afterward
it verifies independent visibility and pressed states in both forms.

At 360 × 380 and 800 × 600 in both schemes, Tab from each password field
reached its visibility button; Space or Enter changed only the intended field.
The focused button had a 2px outline. The dialog fit the viewport, its content
had no horizontal overflow, and the short window scrolled. Escape closed it and
returned focus to the fixture trigger. A synthetic mismatched confirmation
left submission disabled. A second fixture pass submitted a valid synthetic
email with a short password: the form showed its password error, remained open,
and disabled submission. No account was created.

The short-password check exposed a separate validation defect: the sign-up
handler had called email validation three times instead of checking the password
and confirmation. The handler now calls the corresponding validators before
reaching the auth repository. A regression test exercises valid email with short
and mismatched passwords and confirms no repository call; it also verifies the
valid path. Existing treatment of an empty confirmation is unchanged. The
fixture uses the preview's local repository, not a live authentication service;
actual account creation, verification email and native Tauri remain unverified.

## Add term mode focus and switch focus indicator

In Chromium browser preview, activating Replacement with the keyboard moved
focus from the switch to the newly mounted Original term field. That made
changing the choice back require navigating to the switch again. Both mode
changes now retain focus on the switch; Tab proceeds to the active field. A
component regression test failed before this change and verifies both
directions, draft retention, and focus on the glossary field after reopening
in the jsdom harness. Before the follow-up focus fix, Chromium placed initial
focus on the dialog paper rather than the glossary field on open and reopen.
After the entry transition, the dialog now focuses the field if the paper still
owns focus, without overriding a control the user has already chosen. A test
covers both cases and fails when that fallback is removed. Chromium confirmed
initial and reopened field focus, Shift+Tab to the switch, switch focus on both
mode changes, and Escape focus restoration in both schemes at 360 × 380 and
800 × 600. The short window scrolls to the focused field, leaving the opening
explanation above the visible area. Native Tauri has not been checked.

After preserving switch focus, the input's focus outline was clipped inside the
moving switch thumb. The theme now places a 2px focus-visible outline, offset by
2px, around the stationary track instead. The emitted theme rules have a
regression test. Chromium keyboard checks covered Add term and Audio at 360 ×
380 and 800 × 600, in both schemes. The focused track used the theme's dark
foreground in light mode and light foreground in dark mode. Space on Audio's
switch disabled only the pill-click slider; Escape returned focus to Audio's
trigger. In the short window the Audio content scrolls and the first viewport
does not show the sliders. The screenshots below show the same Add term
replacement state at 800 × 600 after the focus-retention change, before and
after the track outline; they are browser-preview captures, not native Tauri:

- [Light before](https://github.com/maus-inc/mausVoice/raw/fcd96f19c4e903e15ad94fcd8dc1404fdc6fb047/docs/assets/437/switch-focus-before-light.png)
- [Light after](https://github.com/maus-inc/mausVoice/raw/fcd96f19c4e903e15ad94fcd8dc1404fdc6fb047/docs/assets/437/switch-focus-after-light.png)
- [Dark before](https://github.com/maus-inc/mausVoice/raw/fcd96f19c4e903e15ad94fcd8dc1404fdc6fb047/docs/assets/437/switch-focus-before-dark.png)
- [Dark after](https://github.com/maus-inc/mausVoice/raw/fcd96f19c4e903e15ad94fcd8dc1404fdc6fb047/docs/assets/437/switch-focus-after-dark.png)

No screen reader, Windows high-contrast mode, native window, physical audio
output, or durable settings write was exercised in this pass.

## Receiver restart: native review gap

The component tests use a mocked receiver and do not establish that the old
native listener has released its socket before a restart or rollback. A source
review found that `remote_receiver_stop` returns after signalling shutdown and
clearing the status; the spawned accept loop owns the listener and exits
asynchronously. An immediate rollback could therefore try to bind the old port
before it was released. Starts now wait for the previous listener to close,
without making stop wait on the local-data write gate. Starts are serialized,
and a stop invalidates a start that has not yet registered its listener.

A Rust socket-level regression test holds the old listener open after stop,
checks that a cancelled waiter does not consume its close notification, forces a
bind failure on an occupied port, then rebinds the old port after release. A
second test checks release on task cancellation. The full Rust library suite
passed 1,013 tests with 55 ignored, including the receiver regressions, and
library Clippy passed. These runs used the extracted sysroot with known vendor
integrity failures and placeholder transcription sidecars, and did not exercise
the complete Tauri command, settings rollback, or a companion device.

A subsequent complete download of the `vendor/sandbox-toolchain` branch was
reassembled and checked against its full manifest. Every listed file was readable,
and the sysroot and Cargo-vendor archives matched, but four font-configuration
symlinks under `system/tools/etc/fonts/conf.d/` failed their checksums because
they resolve to host paths. A later full `sha256sum -c` in an isolated root
passed after supplying font targets matching the manifest: two from fontconfig
2.15.0 and two independently located by their manifest hashes. The other absolute
symlink targets were copied from the host and checked by the same manifest. This
confirms the listed bytes in that isolated context, not the host-resolved payload
used by the earlier tests or the provenance of the manifest itself. Native Tauri
end-to-end verification remains outstanding; neither the browser preview nor the
earlier socket-level tests substitute for a native restart and rollback check.

A later source review found that an accept error exited the listener task while
leaving its native status enabled, so a subsequent start could return that stale
status. The listener lease now clears only its own active generation on any
exit, signals its connections, releases the socket, then notifies restart
waiters. A delayed exit from an older generation cannot stop a replacement.

An isolated Cargo harness compiled the actual state and listener-lease source
files with the vendored dependencies. Tests failed before this change and passed
afterward for unexpected lease exit and task cancellation; removing the generation
guard made the replacement-generation test fail. They also checked shutdown
signalling and socket rebind. A supplemental offline build of the desktop library
and its tests passed Cargo check and Clippy; 20 receiver-filtered tests passed in
the desktop test binary. These used the host-unverified native toolchain and a
Tauri configuration override removing missing sidecar bundle entries; the normal
check stopped at those missing sidecars. This exercises lease destruction, not an
injected `TcpListener::accept` error or the complete Tauri start command. The renderer
refreshes receiver status in the Multi-device dialog, but live notification of an
unexpected listener exit outside that dialog has not been verified. The host
vendor integrity and native end-to-end limitations above still apply.

## Add term draft protection

A browser-preview check found that Escape closed Add term and discarded typed
text without warning. Dismissing a non-empty draft now opens the existing
confirmation pattern for Escape, backdrop, close and Cancel. Cancelling the
confirmation keeps drafts in both modes; confirming discard closes the parent
only after the nested dialog exits, so focus can return to the original trigger.
Saving and closing a clean form still use their existing paths. Regression tests
cover both modes and each dismissal route. Chromium checks at 360 × 380 and
800 × 600 in both schemes confirmed draft retention, discard and trigger focus
restoration. The confirmation fit both viewports. Initially its paper, rather
than its Cancel button, received focus despite the button's autofocus. The shared
confirmation now honours requested Cancel autofocus after entry if the paper
still owns focus, without changing an explicit focus choice. The browser check
confirmed Cancel focus in both themes and sizes; component tests also cover a
busy confirmation, a caller ref and a user-selected action. A separate Chromium
preview check of the profile editor's discard confirmation also covered both
schemes at 360 × 380 and 800 × 600: Cancel received focus, Escape retained a
synthetic draft, and confirmed discard restored focus to the editor trigger.
The dark short-window and light larger-window screenshots were inspected. This
was a preview with synthetic data, not a native persistence check; other
confirmation call sites remain to be individually checked in the browser.

A 12.47-second earlier dark browser-preview GIF records initial focus, typing, the
mode switch, confirmation, cancellation and discard. The validator passed its
motion, captions and three click-position checks. Its sampled frames and named
screenshots were inspected; this is not evidence of native persistence.

The browser-preview capture set is pinned at commit `de17cbfce7bae5a18b3d70a5199efaf7f965556b`:

- [Initial focus before](https://github.com/maus-inc/mausVoice/raw/de17cbfce7bae5a18b3d70a5199efaf7f965556b/docs/assets/437/term-entry-before-dark.png) and [after](https://github.com/maus-inc/mausVoice/raw/de17cbfce7bae5a18b3d70a5199efaf7f965556b/docs/assets/437/term-entry-after-dark.png). The before image disables only the focus fallback in the same preview; it is not an issue-base capture.
- Discard confirmation before the shared focus fallback: [dark](https://github.com/maus-inc/mausVoice/raw/de17cbfce7bae5a18b3d70a5199efaf7f965556b/docs/assets/437/term-discard-dark.png), [light short window](https://github.com/maus-inc/mausVoice/raw/de17cbfce7bae5a18b3d70a5199efaf7f965556b/docs/assets/437/term-discard-light-short.png).
- [Keyboard and discard interaction GIF](https://github.com/maus-inc/mausVoice/raw/de17cbfce7bae5a18b3d70a5199efaf7f965556b/docs/assets/437/term-draft-interaction.gif).

After the shared focus fix: [dark confirmation](https://github.com/maus-inc/mausVoice/raw/4d24c98fc0735836df89f38b3e244846d8e88384/docs/assets/437/term-discard-safe-dark.png), [light short window](https://github.com/maus-inc/mausVoice/raw/4d24c98fc0735836df89f38b3e244846d8e88384/docs/assets/437/term-discard-safe-short-light.png), and the [updated interaction GIF](https://github.com/maus-inc/mausVoice/raw/4d24c98fc0735836df89f38b3e244846d8e88384/docs/assets/437/term-draft-safe-focus.gif). The 12.34-second clip passed the capture validator and its sampled frames, captions and named confirmation image were inspected.

## Narrow insertion and style-hotkey rows

A fresh Chromium preview matrix set `mui-mode` before navigation and checked the
resulting scheme and body background. Twelve settings dialogs were opened in
light and dark at 360 × 380 and 800 × 600 (48 cases). Each named paper stayed
inside the viewport with no paper-level horizontal overflow, Escape dismissed
it, and focus returned to its trigger. This was a default-state geometry and
focus check, not a complete visual or interactive audit. AI transcription and
post-processing initially missed this rerun because their older row selectors no
longer matched the preview page. With the current row labels, the same four
cases passed for each dialog. Native-sidecar error notifications obscured the
transcription screenshot, so it is not an unobscured visual inspection.

Inspecting the narrow screenshots revealed that paper-level overflow checks
missed two readability problems: the insertion row squeezed “Default insertion
method” into a few characters per line, and the 200px hotkey recorder squeezed
“Polished” into two lines. The insertion method and paste-binding rows now stack
at the small breakpoint and remain horizontal at the wide breakpoint. The
style-name column now has a 120px flex basis, allowing the recorder to wrap
below it instead of crushing the name. Long unbroken names can still wrap.

In the preview, both insertion controls and the style recorder were rechecked in
verified light and dark at both sizes. At 360px the insertion labels measured
222px wide and the style name 246px; at 800px the controls remained alongside
their labels. The rows had no horizontal overflow. Keyboard Space opened each
insertion menu, Escape returned focus to its select, and a further Escape closed
the dialog and returned focus to its opener. The hotkey dialog also closed and
returned focus with Escape; recording a native global hotkey and persisting these
settings were not tested. Focused tests check the emitted responsive CSS and
failed when the old narrow layouts were restored, then passed with the fix.

[Before and after screenshots](https://github.com/maus-inc/mausVoice/tree/0544a37f750554c3897e5b0a908e7e397acae71d/docs/assets/437-narrow-review)
show the preview at both sizes and schemes. These are not native Tauri captures.
A style-hotkey GIF is linked below. The [default insertion GIF](../assets/437-default-insertion/default-insertion.gif)
shows both menus opening and closing in the 500px preview without changing a
setting. Its sampled frames, named stills and subtitle strip were inspected;
caption, click-position, motion and smoothness checks passed.

As a separate synthetic layout probe, the visible DOM text was temporarily
replaced with a longer French sentence and a 110-character unbroken style name.
At 360 × 380 in both schemes neither label nor its row overflowed horizontally;
the name wrapped over four lines. [These screenshots](https://github.com/maus-inc/mausVoice/tree/3560167beedacbd15485b67a022a5f26a871c3bd/docs/assets/437-narrow-long)
show that probe. It did not change the underlying translation catalog or app
state, and does not establish actual locale rendering or native persistence.

### Per-app insertion controls

Scrolling further into the same dialog exposed another narrow-window problem:
the 190px select squeezed the app name out of view, and the paste-binding caption
wrapped one or two letters per line. At the small breakpoint the app identity,
insertion select and paste-binding select now stack; at the wide breakpoint they
remain in rows. The redundant column headings are hidden only on the narrow
layout, where each control retains its own caption and accessible name.

The populated Chromium preview was checked in verified light and dark at
360 × 380 and 800 × 600. The Notion name was visible, rows had no horizontal
overflow, and each select opened with Space and returned focus on Escape. Escape
then dismissed the dialog and restored the opener. Focused tests check the
responsive CSS on the actual app and paste rows; restoring their old row
orientation made the test fail. Native insertion and persistence were not tested.

[Before and after screenshots](https://github.com/maus-inc/mausVoice/tree/58bd2f1e09434e095a358ce1f9dda15446d05342/docs/assets/437-app-insertion)
show the two sizes and schemes. For the before shots, the old row orientation and
alignment were temporarily restored in the preview; the newer hidden narrow
column headings remained in effect, so these are not an exact old-commit capture.
The validated [preview interaction GIF](https://github.com/maus-inc/mausVoice/raw/74d3463bddd037f62c4bc648d2ffce11695e7106/docs/assets/437-keyboard-followup/insertion-menu.gif) shows opening the dialog, scrolling to the app rows, opening the Notion menu, and closing the menu with Escape. It does not change a value or demonstrate native persistence.


### Typing-speed and shortcut recorder follow-up

In Chromium preview at 360 × 380 and 800 × 600 in both verified schemes,
selecting simulated typing for the synthetic Slack app exposed its named
default-speed switch. Turning that switch off with Space exposed the named
slider at 5 ms; the row had no measured horizontal overflow. These checks did
not establish native shortcut registration or durable persistence.

In the Keyboard shortcuts dialog at the same sizes and schemes, focusing the
Hold to dictate recorder entered its recording state. The first Escape ended
recording without closing the dialog; focus moved to the dialog container and
the old combination remained visible. A second Escape closed the dialog and
returned focus to the opener. No new key combination was recorded.

[Preview screenshots](https://github.com/maus-inc/mausVoice/tree/74d3463bddd037f62c4bc648d2ffce11695e7106/docs/assets/437-keyboard-followup)
show both flows. The insertion-menu GIF passed the capture validator, including
caption OCR and both click-position checks; its twelve sampled frames and named
stills were inspected. Earlier Style hotkeys captures failed caption OCR; a later [400px preview GIF](https://github.com/maus-inc/mausVoice/raw/a541772f52ad1d6808ebafc479ce98da2aa2cc49/docs/assets/437-style-interaction/style-hotkeys.gif) passed caption and click-position checks. Its sampled frames, caption strip and open, recording and cancelled stills were inspected. It shows the stacked layout and cancelling recording, not saving a hotkey. These browser captures are not native Tauri verification.

## Per-app typing-speed value bubble

A further keyboard check in the browser preview found that the active 39ms
value bubble covered the default-speed switch. The typing-speed track now leaves
space for that bubble. With verified light and dark schemes at 360 × 380 and
800 × 600, the bubble and switch rectangles overlapped in all four old-layout
cases and were disjoint in all four adjusted cases. [Before and after
screenshots](https://github.com/maus-inc/mausVoice/tree/6220d94015fe96268901ca0cc18d8aba8dfc4cac/docs/assets/437-typing-clearance)
show the focused slider; narrow screenshots are scrolled to the control.
Home, End and Left produced 1, 40 and 39ms respectively. Enabling the default
switch hid the custom control; disabling it again initialized it to the 5ms
preview default, matching the existing null/default implementation. These are
preview interactions, not native persistence or typing verification. The
focused unit test failed when the spacing was removed and passed when restored;
the browser rectangle check is the evidence for actual bubble clearance. The [preview GIF](https://github.com/maus-inc/mausVoice/raw/693967a5f703257868c2b26f1fc255b01dbc47d4/docs/assets/437-typing-interaction/typing-speed.gif) shows selecting simulated typing, turning off the default switch and using End to show the bubble at 40ms. The capture passed caption OCR and four click-position checks; sampled frames, caption strip and named stills were inspected.

## Default typing-speed value bubble

A follow-up Chromium preview check found the default simulated-typing slider had
its own value bubble covering the heading at 1ms. The slider row now reserves
32px above the track. With `mui-mode` initialized and the resulting scheme
verified, bubble and heading rectangles overlapped before and were disjoint after
in light and dark at 360 × 380 and 800 × 600. The short and wide screenshots were
inspected. A focused component test checks the spacing and fails when it is
removed. These checks do not establish native typing or durable settings. The
[before and after screenshots](../assets/437-default-typing/) show both sizes
and schemes; the before frames remove the added padding on the same preview,
not an issue-base build. The [preview GIF](../assets/437-default-typing/default-typing.gif)
shows selecting simulated typing and activating the slider. Its click-position,
caption OCR, motion and smoothness checks passed; sampled frames and the subtitle
strip were inspected.

### Shortcut recorder Tab follow-up

In the browser preview at 800 × 600, Tab from the focused Hold to dictate
primary recorder moved to its Revert button, a second Tab reached Add another,
and Shift+Tab returned to Revert, in verified light and dark. This confirms a
keyboard route out without first cancelling the recording. The preview did not
exercise the native global key stream, recording a shortcut or persistence; it
does not establish that native Tab is excluded from recorded combinations.

## Removing a dictation language

In the browser preview, adding a second language, focusing its Remove button and
pressing Enter removed the row but left focus on the dialog's presentation
container. The removed button can no longer receive focus, so the dialog now
returns focus to Add language when the removed button owned it. A programmatic
removal while another control holds focus leaves that control alone. The draft
and save behavior are unchanged.

In verified light and dark Chromium at 360 × 380 and 800 × 600, the second
language menu opened by keyboard and returned focus on Escape. After deleting
the row with Enter, Add language received focus; Escape closed the dialog and
returned focus to Multiple languages. The regression test failed on the previous
focus behavior and now also checks that another focused control is not displaced.
The [before and after screenshots](../assets/437-language-focus/) simulate the
old focus behavior by removing only the focus call in the same preview; they are
not issue-base captures. The [preview GIF](../assets/437-language-focus/remove-language.gif)
shows adding and removing a row, then Tab and Shift+Tab returning to Add language.
Its sampled frames and subtitle strip were inspected; click-position, caption OCR,
motion and smoothness validation passed. No settings were saved and native
shortcut capture or persistence were not tested.

In a separate preview pass at the same two sizes and verified schemes, End in
Language 2's open menu reached Cantonese and Enter selected it. Focus returned
to that select; Escape then closed the dialog and returned focus to the opener.
The change was not saved, and this does not test native language recognition or
persistence.
With three draft rows in the same matrix, removing the primary row promoted the
next row (Auto-detect), retained the third (Español), and focused Add language.
The dialog was closed without saving; native shortcut reassignment was not tested.

## Transcription details: pending save and reopened editor

A deferred-save regression found that two Save activations before the disabled
render started two correction writes. It also found that a save finishing after
Details was closed and reopened could close the new editor. A synchronous guard
now allows one save at a time, and the completion only closes the editor session
that started it. A reopened editor stays disabled until the earlier operation
finishes; on failure its draft remains available and the guard permits retry.
The original persistence operation and its success/error notifications are not
cancelled by closing the dialog.

The component-level regression failed separately for duplicate writes and for
the stale completion before the fix. It now checks both, plus failure and retry;
25 focused tests, lint and TypeScript checks passed. A Chromium preview fixture
replaced the save operation with a delayed synthetic success, then closed and
reopened Details and started a new editor before the delay ended. In verified
light and dark at 360 × 380 and 800 × 600, the new editor remained present and
became enabled after the old completion. Without the session check it disappeared
in all four cases. [Before and after screenshots](../assets/437-transcript-save/)
show that fixture; the displayed success notification is simulated and no
transcript was saved. The [preview GIF](../assets/437-transcript-save/reopened-editor.gif)
shows the sequence with a seven-second simulated save. Its sampled frames and
subtitle strip were inspected; capture validation passed with a warning for a
five-second static wait, and the final caption partially overlaps the simulated
success notification. These are not native persistence or network tests.

The same fixture revealed that disabling the focused Save control briefly left
focus on the document body; an immediate Escape did not reach Details. After a
short delay MUI moved focus to the dialog container and Escape worked. When Save
owned focus at submission, the dialog now moves focus to Close without scrolling
the busy editor out of view. It does not move focus if another control owned it.
In verified light and dark at both sizes, Close received focus and Escape closed
the dialog while the synthetic save was pending. Component tests cover focus
and the no-steal case. The [busy-state screenshots](../assets/437-transcript-busy/)
compare the same fixture with and without the focus call. The [keyboard-save GIF](../assets/437-transcript-busy/keyboard-save.gif) uses
the same simulated delay. A mouse click on Save also focused Close in the same
four delayed-preview cases, and Escape closed Details. An immediately resolved
synthetic save likewise left Close focused and Escape working in those cases.
Saving unchanged text returned focus to Edit without starting the save, and
Escape closed Details in the same four cases. No native save or screen-reader
session was exercised.

## Settings dialogs at 125% CSS zoom

A Chromium preview matrix repeated twelve settings dialogs with the scheme set
before navigation and the body at 125% CSS zoom. The physical viewports were
450 × 475 and 1000 × 750, equivalent to 360 × 380 and 800 × 600 before scaling.
In 46 automated cases the initial dialog paper stayed within the viewport with
no paper-level horizontal overflow; Escape dismissed it and returned focus to
its opener. The narrow Profile row's automatic center click was intercepted by
the sticky settings header in both schemes. A separate pointer check scrolled
until the visible portion of Name was hit-testable and opened the dialog in
both schemes; its paper fit without horizontal overflow, and Escape restored
focus. The header leaves only a small portion of the row visible at that scroll
position; the preview's floating eye also covers part of the lower right.

The [inspected screenshots](../assets/437-zoom-review/) show Profile and Text
insertion in dark and Style hotkeys in light at the smaller size. This is a
CSS-zoom default-state geometry and dismissal check, not native operating-system
scaling or an audit of every nested control.

### Success notification over Details

In a separate Chromium hit-test with a synthetic three-second save, Details was
closed and reopened before the first save completed. At 800 × 600 in verified
light and dark, the resulting bottom-right success toast covered the center of
Details' Close button until the toast went away. At 360 × 380, the button center
remained hit-testable in both schemes, though the toast overlapped the footer.
The toast was not repositioned in this pass: it is shared application chrome,
and changing its location or suppressing save feedback would affect more than
this editor. Escape and the toast's close control provided other routes. The
later Transcript save feedback follow-up addresses this specific collision; it
is not a native check. No real transcript was written by this fixture.

## History delete and Undo notification

In the populated Chromium preview, keyboard Enter opened the first History row's
Options menu and activated Delete. The row disappeared, the five-second Undo
notification appeared, and Undo received focus. Enter on Undo restored that same
row and returned focus to its Play audio control. This was checked in verified
light and dark at 360 × 380 and 800 × 600. The [inspected screenshots](../assets/437-history-undo/)
show the pending and restored states at the short dark and wider light sizes.
A separate preview pass allowed the five seconds to expire: the row stayed
removed, Undo disappeared, and focus moved to the next row's Play audio button
in the same four cases. When focus was moved to Import audio before expiry, it
remained there instead. The fixture does not verify native durable deletion or
restart recovery.

## Audio slider keyboard context in short windows

At 360 × 380, keyboard Tab reached the Pill click volume thumb but the browser
scrolled its heading and 35% readout above the visible dialog content. The slider
now scrolls its whole setting into view on keyboard-visible focus when the
setting fits in the dialog's content area. When it does not fit, it leaves the
browser's focus scrolling alone rather than pushing the thumb out of view.
Pointer focus does not invoke this adjustment.

In the Chromium preview, Tab kept the heading, description, value and thumb
visible in verified light and dark themes at 360 × 380. The
[before and after screenshots](../assets/437-audio-focus/) show the state;
“before” suppresses only the new scroll call, not the issue-base build. Pointer
dragging in both themes changed the value from 35% to 15% without changing the
content's scroll position. Home, End and ArrowLeft reached 5%, 50%, 45% on the
first slider and 0%, 100%, 95% on the second; both values survived closing and
reopening in the preview, and disabling feedback disabled only the first slider.
Those checks also passed at 800 × 600 in both themes.

At 360 × 300 and at 360 × 380 with 125% CSS zoom, the full setting did not fit:
the thumb remained visible when reached with Tab, but its heading was still
outside the content viewport. This is a measured limitation, not a native OS
scaling or screen-reader test. The unit test verifies the fit and pointer guards;
removing the focus handler made that test fail. An attempted GIF capture showed
the intended interaction, but its caption OCR validation failed at the short
viewport, so it is not included as validated evidence. No native audio output or
persistence across an app restart was tested.

## Profile saving focus

In the account preview, starting a delayed name save with the keyboard disabled
all of Edit profile's controls, including the focused Save button. Chromium
then moved focus out of the dialog in the tested wider case. Save now remains
focusable and is marked busy and unavailable while the existing synchronous
in-flight guard rejects repeat submissions. Cancel and dismissal remain blocked
while the write is pending, as before. The button retains the muted pending
appearance and a visible keyboard focus ring.

The [before/after screenshots and recording](../assets/437-profile-busy/) use
a synthetic delayed save, not a real profile write. In verified light and dark
at 360 × 380 and 800 × 600, keyboard Enter and pointer activation retained
focus on the pending button; a second Enter did not start another save and
Escape did not close the pending dialog. A simulated failure left focus on Save
and allowed a successful retry; a simulated success restored focus to the
profile opener. The component test also checks the busy semantics, duplicate
submission guard, failure and retry. The test failed on the old native-disabled
button. The 500 × 600 dark recording passed capture validation with a 3.7-second
static-hold warning; its sampled busy frame, stills and captions were inspected.
These are browser-preview checks, not native focus, screen-reader or durable
profile persistence tests.

## Dictation language saving focus

A separate delayed-save check found the same loss of a usable focus target in
Dictation language: its focused Save became natively disabled and Chromium
moved focus outside the dialog paper. While the save is pending, Save now stays
focusable with `aria-disabled` and `aria-busy`; its existing in-flight guard
still rejects repeated saves and its existing close guard blocks dismissal.
The pending button remains muted, with the normal visible keyboard focus ring.

The [before/after images and GIF](../assets/437-language-busy/) use a synthetic
save rather than writing shortcuts. Keyboard and pointer starts were checked in
verified light and dark at 360 × 380 and 800 × 600. While pending, focus stayed
on Save, a second Enter did not start another operation, and Escape left the
dialog open. A simulated failure displayed the existing partial-save warning,
kept focus on Save and allowed a retry; simulated success restored focus to the
opening row. The concurrent component test failed before the change and now
checks the same focus, guarded submission, failure and retry paths. The dark
500 × 600 recording passed the capture checks; its sampled busy frame, stills
and captions were inspected. Native hotkey registration, real shortcut writes
and screen-reader announcements were not exercised by this fixture.

## Style-hotkey saving focus

The Style hotkeys Save likewise lost focus when the pending operation disabled
it. It now remains focusable and reports `aria-disabled` and `aria-busy` while
saving, with disabled styling and pointer interaction blocked. The existing
synchronous in-flight guard continues to prevent duplicate replacements and
closing while saving. Load-error and conflict-reload restrictions remain.

The [before/after stills and GIF](../assets/437-style-busy/) use a synthetic
replacement and native-sync result, not a database write or registered shortcut.
Keyboard and pointer starts were checked in both verified themes at 360 × 380
and 800 × 600. Duplicate Enter and Escape were blocked while saving; a simulated
failure kept focus and allowed keyboard retry, and simulated success restored
focus to the opener. The regression test failed before the change; focused
component tests now cover the pending lock, conflict-reload guard and retry. The
500 × 600 recording passed validation and its encoded pending frame was inspected.

**Earlier finding, resolved below:** on simulated failure at 800 × 600 the global error toast overlaps
and intercepts the center of Save in both themes (the two `style-toast-block`
images); keyboard retry works. This is related to the previously recorded
transcript toast collision, but the error still needs to remain visible and
announced. This fix does not claim to resolve that overlap or verify native
persistence, global hotkey synchronization or screen-reader announcements.

### Style-hotkey save error follow-up

The collision described above is fixed for a failure belonging to the open
Style hotkeys session: the existing error text now appears in an in-dialog alert
instead of a global toast. It is revealed without moving focus away from Save,
cleared on retry or close, and long unbroken text can wrap. If an external
close/reopen happens while a request is pending, its failure is still reported
as a global error rather than being attached to the new session. This fallback
can still overlap a dialog and is not a global toast-position fix.

[After stills and retry recording](../assets/437-style-error/) use simulated
save failure and success. In both verified themes at 360 × 380 and 800 × 600,
the error was visible, Save's center was hit-testable, and a pointer retry
completed and returned focus to the opener. The recording passed capture
validation; the screenshot and sheet were inspected. Component tests cover
replacement and native-sync errors, retry, and failures after an external
close/reopen; native sync and screen-reader announcements were not exercised.
The earlier `style-toast-block` images are the before evidence. This does not
resolve the separate delayed-transcript notification collision.

## Change password pending focus

A synthetic standalone component harness found that submitting a reset request
natively disabled both controls and moved focus outside the dialog paper. The
pending submit button now keeps focus with `aria-disabled` and `aria-busy`,
muted styling and blocked pointer events; the existing synchronous guard still
prevents duplicate requests and dismissal. The focused component regression
failed before this change and passes afterward.

[Before/after screenshots and a recording](../assets/437-password-busy/) use a
fixture address and simulated delayed request. Keyboard success and failure,
keyboard retry and pointer success passed in verified light and dark at 360 ×
380 and 800 × 600. Duplicate Enter and Escape did not submit or dismiss while
pending; success returned focus to the harness opener. The 500 × 600 recording
passed capture validation and its pending screenshot and sheet were inspected;
the harness emitted a React key warning for the formatted email. Neither this
fixture nor the personal preview sends an email, and no actual email delivery,
native auth integration or screen-reader announcement was verified.

**Earlier finding, resolved below:** a simulated reset failure toast covers the center of the retry
button at 360 × 380 in both themes; keyboard retry remains possible. The
`password-busy-error` stills document this separately from the pending-focus
fix. Global toast collisions are not fixed by the change above.

### Password reset error follow-up

For the still-open request session the existing error text now appears in a
revealed in-dialog alert instead of a toast, leaving the retry button exposed.
It clears on retry or close. If the dialog is externally closed and reopened
while the request is outstanding, failure is still reported globally and
success no longer closes the new session. That fallback is not a general fix
for toast collisions.

[After stills and retry recording](../assets/437-password-error/) use a fixture
address and simulated failure/success. At 360 × 380 and 800 × 600 in both
verified themes, the alert was visible and pointer retry reached the button;
keyboard focus stayed on it. The recording passed capture checks and its
failure screenshot and sheet were inspected. The formatted-email React key
warning also appeared in this harness. Tests cover failed retry and externally
reopened sessions; no reset email was sent and native authentication and
screen-reader announcements remain unverified. The earlier
`password-busy-error` images document the before collision.

## Transcript save feedback follow-up

The delayed save collision recorded above is addressed when Transcription
Details is open. Results are now shown in a dismissible status or error inside
that dialog, rather than a global toast over its footer. A result from a prior
editor session is explicitly labelled as an earlier transcript save; it does
not close the current editor, replace its draft or move keyboard focus. The
alert can be dismissed to recover space in short windows, returning focus to
Close. If Details is closed when a save finishes, the existing global snackbar
still reports the outcome. Notifications from other operations or stale
results while another modal is open can still overlap controls: this is not a
general toast-placement fix.

[Before/after screenshots and the recording](../assets/437-transcript-feedback/)
use a simulated delayed save, not a database write or glossary operation. In
both verified themes at 360 × 380 and 800 × 600, current-session and earlier
success and failure stayed visible, Close remained hit-testable, and an earlier
result kept the reopened editor and its focus. The dismiss control removed the
notice and returned focus to Close. The 500 × 600 recording passed with a 4.5s
static-wait warning; its still and contact sheet were inspected. The keyboard
and pointer checks do not establish native persistence or screen-reader
announcements. The lifecycle test now uses the project's FormatJS test shim:
without it the previous success fixture threw a missing-message-ID exception,
which was caught as a save error and did not actually test the success path.

## Style-hotkey session ownership

A deferred component test found that an old successful replacement or native
sync could close a Style hotkeys dialog reopened externally while the save was
pending. The completion now closes only the session that started it; a late
conflict reload likewise cannot overwrite the reopened editor. The committed
replacement still updates shared state and syncs to native. If an old conflict
must be reported outside its original session, the existing translated conflict
message is shown globally rather than inserting a stale error in the new dialog.

The [before/after images and recording](../assets/437-style-session/) simulate
both an externally triggered close/reopen and a delayed save; the normal dialog
controls themselves remain locked while saving. Both verified schemes at 360 ×
380 and 800 × 600 showed the simulated old success closing the reopened dialog
before the change and leaving it usable afterward. The recording passed
validation; its close/reopen frames and final still were inspected. Deferred
component tests cover completion at replacement and sync, plus conflict reload;
the success tests failed before the guard. These fixtures do not verify a real
database transaction, native hotkey registration or external window lifecycle.

## Microphone preference pending focus

While a microphone preference write is pending, Save now retains keyboard
focus and exposes its busy and disabled state without becoming a natively
disabled button. The existing synchronous guard still prevents duplicate
writes; unchanged preferences remain natively disabled. A deferred component
regression covers focus, duplicate submission, dismissal and retry after error.

[Before and after screenshots](../assets/437-microphone-busy/) show the pending
state in both verified schemes at 360 × 380 and 800 × 600. In Chromium preview,
a simulated five-second write caused focus to leave the dialog before the
change; afterward it remained on Save, and repeated Enter and Escape did not
start another write or dismiss the dialog. The stills do not by themselves show
focus ownership: that was checked through the active element. This fixture does
not exercise native device discovery, preference persistence or a screen reader;
no recording was captured for this change.

A follow-up check found that a successful save also removed focus when Save
became natively disabled. If focus is still on Save at completion, it now moves
to Close once that action is enabled; if focus has moved elsewhere, it is left
alone. Deferred component tests and the same simulated Chromium theme/size
matrix cover both cases. The success screenshots are in the same directory.
The synthetic success toast overlapped the Close button's center at 800 ×
600 in both themes (hit-tested); the follow-up below addresses that specific
collision. Native persistence and assistive technology remain untested.


## Microphone save result placement

A successful preference save now appears once as a status inside the open
microphone dialog rather than as a toast over its actions. The message clears
when the selection changes or the dialog reopens. A result from a session
closed externally is reported globally instead of changing the reopened
dialog; deferred tests cover both stale success and failure. Other global
notifications can still overlap the dialog.

The [before and after screenshots](../assets/437-microphone-feedback/) use a
simulated delayed write. In verified light and dark schemes at 360 × 380 and
800 × 600, the status was present, focus returned to Close, and its center
was hit-testable after success. Before the change, the save toast intercepted
Close at 800 × 600 in both schemes. These browser fixtures do not exercise
native microphone discovery or persistence, or screen-reader announcements.
The 500 × 600 simulated recording passed capture validation; its contact
sheet was inspected. Its selected device reverts because the fixture delays
without persisting the preference, so it is not evidence of a native write.

## Update-channel confirmation

In the Chromium desktop preview, keyboard Enter on the Beta tab opened the
“Join the beta channel?” confirmation. In verified light and dark at 360 × 380
and 800 × 600, the named dialog stayed inside the viewport with no horizontal
paper overflow. Initial focus was on the dialog; Tab moved to Cancel, Enter
closed it, and focus returned to the Beta tab. A separate pass checked Escape
and the same focus return. The [dark short-window and light wider screenshots](../assets/437-beta-confirm/)
show the confirmation; the dark short-window image was visually inspected.
Neither pass activated Join beta, changed the update channel, or checked native
updating, persistence, translations, or screen-reader announcements.

## Create-style discard confirmation

In Chromium preview, entering a synthetic name in Create style and pressing
Escape opened its nested Discard changes confirmation. In verified light and
dark at 360 × 380 and 800 × 600, the confirmation fit with no horizontal
paper overflow and focused Cancel. Escape returned to the wizard with the draft
intact; opening the confirmation again and choosing Discard closed the wizard
and restored focus to Add Style. The [screenshots](../assets/437-style-create-discard/)
show the nested confirmation; the dark short-window image was visually
inspected. The preview-only eye overlaps the parent wizard's footer in that
image, not the confirmation. This checks a synthetic unsaved draft, not a saved
style, native persistence, translations, or screen-reader announcements.

## Edit-style and style-row confirmations

A separate Chromium preview pass created a synthetic style, opened Edit, changed
its name, and pressed Escape. In verified light and dark at 360 × 380 and
800 × 600, the nested discard confirmation fit without horizontal paper overflow
and focused Cancel. Escape returned to the editor with its changed draft; a
second Escape followed by Discard closed the editor and returned focus to the
style's options button. Opening that button's Delete action showed a separate
confirmation with Cancel focused; Escape closed it, preserved the style row and
returned focus to its options button. Delete was not confirmed.

The [screenshots](../assets/437-style-confirmations/) include both dialogs in
both sizes; the two dark short-window images were visually inspected. The mock
creation-success toast overlaps the parent editor footer in the edit screenshot,
though not the confirmation. The preview's eye control intercepted the short
wizard's Next button during setup, so the wizard was advanced by keyboard rather
than pointer. These checks do not establish native creation or deletion, durable
persistence, translated layouts, or screen-reader announcements.

The editor's own Delete button opens a distinct confirmation. With a changed
synthetic draft, keyboard Enter opened it in the same two themes and sizes;
Cancel received focus, the paper fit without horizontal overflow, and Escape
returned focus to the editor's Delete button without losing the draft. The
[dark short-window and light wider screenshots](../assets/437-style-confirmations/)
include this nested path. The dark image was visually inspected. Confirming the
delete and native storage were not tested.

## ElevenLabs surcharge disclosure in a short window

A Chromium preview fixture exposed the otherwise provider-dependent ElevenLabs
keyterms setting by overriding only its availability flag; it did not configure a
provider or submit a preference. At 360 × 380, the confirmation's explanation
scrolled within a 116px content viewport, but keyboard focus started on the
paper, PageDown did not move the content, and Tab skipped straight to Cancel.
That left the last part of a disclosure about sending dictionary entries and a
20% surcharge out of view to a keyboard user. The explanation now has a named
keyboard focus target and visible focus outline. This is limited to the
surcharge confirmation rather than adding a tab stop to every confirmation.

In verified light and dark at 360 × 380 and 800 × 600, Tab reached the
explanation, PageDown scrolled the short view to the end (0 to 64px), and the
next Tab reached Cancel. Escape closed the dialog and returned focus to the
switch, which remained off. At the larger size the full explanation fit without
scrolling. A component test checks the named focus target, disclosure text and
dialog description; changing its tab index to -1 made the test fail. The
[before/after images](../assets/437-keyterms-consent/) use the same preview:
for the before images the fixture replaced the new focusable explanation with
the original plain message, while the availability override remained. The dark
short-window after image was inspected. No live ElevenLabs key, billable
operation, persistent setting write, native window or screen reader was used;
the [keyboard recording](../assets/437-keyterms-consent/keyterms-keyboard.gif) uses the same availability fixture. Its sampled frames and scrolled still were inspected; motion and click-position checks passed, but caption OCR failed at this short viewport, so it is not a fully validated capture.

## Import pairing failure in a short window

A Chromium preview with an invalid, synthetic invite exposed an error toast over
both actions of the nested Import pairing invite dialog. At 360 × 380 in verified
light and dark schemes, the toast intercepted the center of Pair. At 800 × 600
it did not. The error now appears as a translated alert inside the dialog; it
is deliberately generic so an underlying error cannot disclose the invite or
other connection details. Editing the invite clears the alert, and a failed
attempt leaves the draft and focus in place for retry. The content scrolls to
show the alert when focus remains on the action.

The [before and after screenshots](../assets/437-invite-error/) cover both
schemes and sizes. The short dark before and after were visually inspected; the
Pair center was hit-testable after the change in all four cases. A deferred
component test covers duplicate activation, retained draft and focus, error,
editing, and successful retry; the new alert assertion failed against the old
implementation. These checks use an invalid preview invite and mock the retry;
they do not establish real pairing, native persistence or screen-reader output.
The [preview recording](../assets/437-invite-error/invalid-invite.gif) shows
an invalid invite, the inline error and editing to clear it; it passed motion,
caption OCR and click-position checks, and its sampled frames were inspected.
It does not show a successful real pairing. Other global notifications can still
overlap dialogs.

## Manual trusted-device save failure

A Chromium preview fixture injected a failed manual trusted-device write. At
800 × 600, the error toast intercepted Save's center in both verified schemes;
at 360 × 380 the center remained hit-testable for the short synthetic error.
The failure now appears as an alert inside the form, leaving Save focused and
hit-testable. It tells the user to check trusted devices because the multi-step
edit can fail after an earlier write has already succeeded. Editing clears the
message. It does not report the raw error, which could contain sensitive device
or connection details.

The [before and after screenshots](../assets/437-manual-pair-error/) cover both
schemes and sizes. The dark short after and wider before/after and the light
wider after were visually inspected; hit-testing was repeated after the final
refactor. A deferred component test checks retained draft and focus, no duplicate
global notification, editing, and retry; its alert assertion failed on the old
implementation. The [recording](../assets/437-manual-pair-error/simulated-failure.gif)
uses an injected failure and synthetic form values, and passed motion, caption
OCR and click-position validation; its sampled frames and final still were
inspected. These fixtures do not prove native persistence, recovery from a
partially completed rename, actual device communication, or screen-reader output.
Other global notifications can still overlap dialogs.

### Pairing may finish only partly

The invite failure message initially said that pairing failed and suggested a
retry. Tracing the real action showed a narrower truth: the native pairing
command can return a device, the renderer can register it, and the subsequent
preferred-target write can still reject. The message now says pairing did not
finish and asks the user to check trusted devices before retrying. A component
assertion failed against the previous copy. An action-level test uses the real
write lease and store with a mocked native result and failed preference write;
it observes the registered receiver despite rejection. It does not prove the
native database or either machine's actual state.

The updated [screenshots and preview recording](../assets/437-invite-error/)
show the revised guidance after an invalid synthetic invite, not that partial
native outcome. Chromium verified the selected scheme and Pair hit target in
both themes at 360 × 380 and 800 × 600; the short dark and wider light images
were visually inspected. The refreshed recording passed capture validation and
its sampled frames, subtitle strip and error still were inspected. No actual
receiver or durable pairing was used.

### German guidance at very short heights

A separate Chromium preview used the actual German locale and an invalid
synthetic invite at 360 × 380 and 360 × 300, in light and dark. At 380px the
longer message nearly fills the content region. At 300px the alert is taller
than the 62px content viewport; the initial view shows its beginning rather
than the whole message. With focus still on Pair, Shift+Tab twice reached the
textarea. Repeated PageDown scrolled the content from 113px to its 338px end,
where the bottom of the alert was within the content viewport. The
[initial and end screenshots](../assets/437-invite-long/) show these states;
the short dark and end dark images were inspected. This is a narrow keyboard
check, not a screen-reader or native-window test. The extra scrolling required in
a 300px-high window is a limitation, not evidence that the entire message is
visible at once.

## Keyboard access to pairing error details

The short-height check above required moving back to the input before PageDown
could scroll the long error. Both the invite and manual-device failure alerts
now have a visible keyboard focus target, without moving focus automatically
when an error arrives. From the retained Pair or Save button, Shift+Tab twice
reaches the alert; PageDown can then scroll the content. The extra tab stop is
present only while the failure is shown.

In Chromium at 360 × 300, 360 × 380 and 800 × 600, the German invite error and
the English synthetic manual-write error received keyboard focus in both
verified themes, and repeated PageDown reached the bottom of each alert.
[Focused screenshots](../assets/437-pair-error-focus/) include all twelve
cases; the dark short and light invite states were visually inspected. Two
component assertions failed before the change. The [invite](../assets/437-pair-error-focus/invite-keyboard.gif)
and [manual](../assets/437-pair-error-focus/manual-keyboard.gif) preview clips
show the focus path and passed motion, caption OCR and click-position checks;
their sampled frames, caption strips and focused stills were inspected. The
clips use an invalid invite and an injected write failure respectively, and do
not demonstrate native device operations or screen-reader announcements.

## OpenAI-compatible path help

In the API provider form, moving the pointer away after keyboard focus reached
“About the /v1 path setting” dismissed its tooltip and removed the description
while the help button still had focus. This could also happen when the pointer
left the control as the form scrolled. A pointer-leave no longer closes the help
while its button retains focus; blur and Escape still dismiss it, and a
pointer-only hover still closes on leave. A component regression test failed
before the change and covers both focus-plus-pointer and pointer-only paths.

In the desktop Chromium preview, the OpenAI Compatible add form was checked in
verified light and dark themes at 360 × 380 and 800 × 600. After Tab focused the
help, moving the pointer onto and then away from it left the explanation visible
and connected by `aria-describedby`. The tooltip fit the viewport in those four
cases. Escape dismissed the help without closing the dialog; Tab reached the
named switch, Space toggled it, and a subsequent Escape sequence dismissed the
dialog and returned focus. [Before and after screenshots](../assets/437-provider-path/)
record all four cases; the dark short pair and light 800px after image were
inspected. In the short dark view, the tooltip covers part of the form while
open; it is dismissible and does not cover its focus target. The inspected
[preview clip](../assets/437-provider-path/keyboard-help.gif) shows keyboard
focus, pointer movement and Escape, and passed motion, caption OCR and
click-position checks. The clip uses the preview provider form: it does not test
an endpoint, native persistence or screen-reader announcements.

## Checklist help under mixed keyboard and pointer use

The same pointer-leave issue was reproduced independently on the Home
getting-started checklist: its help disappeared and lost `aria-describedby`
even though keyboard focus remained on the information button. The checklist
now keeps that help open while its button is focused; blur and Escape still
close it, and pointer-only hover still closes on leave. The component regression
failed before the change and passed afterward, including a pointer-only check.

The preview normally hides this checklist for its seeded state. For this check
only, its visibility guard was temporarily bypassed and then restored; no actual
app detection or onboarding completion was exercised. At 360 × 380 and
800 × 600 in verified light and dark themes, Chromium tabbed to the first
information button, moved the pointer over and away, and confirmed that the
explanation stayed visible and linked to the focused control. Escape dismissed
it without moving focus. [Before and after images](../assets/437-checklist-focus/)
cover all four cases; the short dark pair and light 800px after image were
inspected. The [preview clip](../assets/437-checklist-focus/keyboard-help.gif)
shows the keyboard focus, pointer departure and Escape, and passed motion and
caption OCR checks; its sampled frames, caption strip and dismissed still were
inspected. Native app detection and screen-reader announcements remain untested.

## Managed-status help with mixed input

The shared managed-status tooltip also closed on pointer leave while its button
retained keyboard focus. It now stays visible while that button remains focused;
blur, Escape and pointer-only departure continue to dismiss it. A component test
failed before the change and checks both the mixed-input and pointer-only paths.

A Chromium component fixture rendered the real managed dictionary row action
with the production theme. In both verified themes at 360 × 380 and 800 × 600,
Tab focused the status button, and moving the pointer over and away retained the
visible tooltip; Escape dismissed it without moving focus. [Before and after
images](../assets/437-managed-focus/) record all four cases; the dark short pair
and light 800px after image were inspected. The [clip](../assets/437-managed-focus/keyboard-status.gif)
shows the focused status, pointer departure and Escape; it passed motion and
caption OCR checks, and sampled frames, caption strip and state stills were
inspected. This isolated fixture is not an organization account, a full route,
or native or screen-reader verification. The other managed-status consumers
share this component but were not individually rechecked in this mixed-input run.

## Clipped text under mixed input

The overflow-text tooltip had the same pointer-leave problem for both focusable
standalone text and a clickable row that owns focus. It now stays open while the
appropriate trigger or containing row is focused; Escape still closes it. The
component regression covers the two focus owners. Removing the focused-trigger
guard failed the standalone assertion, and removing the parent-focus branch
failed the row assertion.

A Chromium fixture rendered the real components with the production theme and
long synthetic text. In verified light and dark themes at 360 × 380 and
800 × 600, Tab reached each focus owner; moving the pointer onto and then away
from the clipped text retained its tooltip. Escape dismissed it without moving
focus. [Before and after images](../assets/437-overflow-focus/) cover both
variants at all four theme/size combinations; the short dark row pair and the
light 800px standalone after image were inspected. The [clip](../assets/437-overflow-focus/keyboard-overflow.gif)
shows both focus paths and Escape; it passed motion and caption OCR checks, and
its sampled frames, caption strip and state stills were inspected. This fixture
does not establish behavior on every route or in native Tauri or a screen reader.

## Speed explanation under mixed input

The Home speed explanation was also dismissed by pointer departure while the
speed card retained keyboard focus, removing its `aria-describedby` link. It
now remains open until blur or Escape in that case; a pointer-only hover still
closes on departure. The component test failed before the change and checks
both mixed-input and pointer-only paths.

In the desktop Chromium preview at 360 × 380 and 800 × 600 in verified light
and dark themes, Tab focused the speed card, and moving the pointer onto and
away from it retained the linked explanation. Escape dismissed it while focus
remained on the card. [Before and after images](../assets/437-speed-focus/)
cover all four cases; the short dark pair and the light 800px after image were
inspected. At 360 × 380 the card itself sits partly below the viewport and the
preview-only eye overlaps its edge; the explanation is visible, but that image
is not evidence that the entire card is unobstructed. The [preview clip](../assets/437-speed-focus/keyboard-help.gif)
shows focus, pointer movement and Escape, and passed motion and caption OCR
checks. Its sampled frames, caption strip and state stills were inspected; one
sample also shows a momentary heatmap tooltip as the pointer crosses the chart.
This does not test native Tauri or screen-reader announcements.

## Shortcut-summary explanation under mixed input

On the Settings overview, moving the pointer away from a focused shortcut
summary also hid its explanation and removed `aria-describedby`. The row now
retains that help while focused; blur, Escape and pointer-only departure still
close it. A component test failed before the change and checks mixed input and
pointer-only hover. The existing navigation tests continue to pass.

In the Chromium desktop preview, the Hold to dictate summary was checked in
verified light and dark themes at 360 × 380 and 800 × 600. Tab focused the row,
then moving the pointer over and away left the explanation visible and linked;
Escape dismissed it while preserving focus. [Before and after images](../assets/437-summary-focus/)
cover all four cases; the short dark pair and light 800px after image were
inspected. The [preview clip](../assets/437-summary-focus/keyboard-help.gif)
shows the focus path, pointer departure and Escape, and passed motion and
caption OCR checks. Its sampled frames, caption strip and state stills were
inspected; a different row's tooltip appears briefly as the pointer crosses it.
Other summary rows share this component but were not individually rechecked for
mixed input. Native Tauri and screen-reader announcements remain untested.

## API key card focus help and narrow layout

In the Chromium desktop preview, both Edit key and Delete key lost their tooltip
when the pointer left a still-focused button. The focused tooltip now stays open;
Escape closes it without dismissing the surrounding dialog, and pointer-only
hover still closes on departure. Component tests failed before each fix and
pass afterward. Eight before/after cases cover both buttons, verified light and
dark themes, and 360 × 380 and 800 × 600; see [images](../assets/437-key-tooltip-focus/).

Those images exposed a separate narrow-card failure: the card exceeded its
scrolling content, the name collapsed to roughly 10 px, and the repair alert's
message became a column of characters. The single-column grid can now shrink,
and the card header and repair alert wrap. Four preview cases checked card and
content bounds, name and alert message widths, and hit targets for Edit, Delete
and Re-enter key. At 360 × 380 the content width changed from 336 px of scroll
width in a 294 px viewport to 294 px; the name grew from about 10 px to 157 px.
[Before and after images](../assets/437-key-narrow/) show these cases. The
preview uses seeded credential state, not a real key or native persistence. The narrow-layout GIF attempts showed the intended interaction, but caption OCR failed; they are not counted as validated evidence. Native Tauri and screen-reader verification are still outstanding.

## Sender and receiver status under mixed input

In a Chromium component fixture with synthetic paired-device state, both status
chips lost their description after the pointer left while the chip retained
keyboard focus. They now retain it until blur or Escape; pointer-only hover still
closes on departure. A component regression failed before the change and checks
both chips, pointer-only exit, blur and Escape.

The fixture checked each chip in verified light and dark schemes at 800 × 380
and 1100 × 600, including the description link, focus outline, tooltip bounds
and Escape focus. The chips are intentionally hidden below the small breakpoint,
so a 360px case does not exercise them. [Before and after images](../assets/437-chip-focus/)
cover all eight cases; the dark 800px receiver pair and light 1100px sender
after image were inspected. The [preview clip](../assets/437-chip-focus/keyboard-help.gif)
shows sender focus, pointer departure and Escape. It passed motion and caption
OCR checks; sampled frames, caption strip and named stills were inspected. This
is a component fixture, not a native pairing, routing or screen-reader test.

## History action labels under mixed input

In History, Copy text, Retranscribe and Options lost their visible labels when
the pointer left a still-focused control. Each now keeps its tooltip through
that movement; blur, Escape and pointer-only departure still dismiss it. A
regression test for each action failed before the change and passes afterward.

Chromium preview checked all three actions in verified light and dark schemes
at 360 × 380 and 800 × 600: focus and its outline remained, the tooltip stayed
within the viewport, and Escape dismissed it without moving focus. Options
continued to open its menu, hide the Options tooltip while open, and restore
focus on Escape in the four theme/size cases. [Before and after images](../assets/437-history-tooltip-focus/)
cover the twelve cases; the dark 360px Options pair and light 800px Copy after
image were inspected. A tip card appeared behind the menu during the separate
small-window menu check.

The [preview clip](../assets/437-history-tooltip-focus/keyboard-help.gif) shows
Options focus, pointer departure and Escape. It passed motion and caption OCR
checks; the sampled frames, caption strip and named stills were inspected. A
Retranscribe tooltip appears momentarily as the pointer crosses its neighbor.
This preview does not verify native copy, audio, retranscription, export or
screen-reader announcements.

## Style prompt edit help with mixed input

In the Styles preview, a custom style's View full prompt dialog has an Edit style
button. Keyboard focus showed its tooltip, but moving the pointer across and off
the button closed the tooltip while focus remained there. The button now keeps
its label until focus leaves or Escape dismisses it; pointer-only hover still
closes on departure. Escape first dismisses the visible help and leaves the
prompt dialog open; a second Escape closes the dialog. The tooltip state resets
when the dialog closes.

A regression test failed before the change and passes after it. In the Chromium
preview, a newly created mock style reproduced the loss before the fix in light
and dark at 360 × 380 and 800 × 600. The same four cases after the change retained
the tooltip, kept it within the viewport, and dismissed it without moving focus.
The dialog subsequently closed on a second Escape. Screenshots in
`docs/assets/437-style-view-focus/` show the before and after states; the fixture
and saving use the preview backend, not native style persistence or a screen
reader. The [preview GIF](../assets/437-style-view-focus/style-edit-help.gif)
shows creation of the fixture, keyboard focus, pointer departure and Escape. It
passed capture validation with warnings: the Add Style selector matched three
buttons (the first was used) and a 4.9-second hold allowed the saved notification
to clear. The named stills and contact sheet were visually inspected.

## Dictionary creation: partial failure and post-create callback

A follow-up boundary review found two distinct failure paths in the Add term
workflow. In a jsdom component integration probe, the actual DictionaryPage,
AddTermDialog, write lease and mutation queue used a synthetic repository: the
first of two glossary creates succeeded, the second stayed pending and then
rejected. The dialog closed immediately; the first item remained, the failed
item was rolled back, an error snackbar was requested, and reopening the dialog
showed a blank draft. The pre-existing implementation therefore leaves a partial
result and loses the failed input. This probe does not establish native SQLite
or real user-device behavior, and **the partial-save/draft issue remains
unfixed**. Retrying the whole pasted list can duplicate the successful term. A
rejected write may also have committed before its response was lost, so a
simple "retry all" or an assertion that every rejection means no write is not a
safe fix. A durable solution needs explicit pending, partial and unknown outcomes,
idempotent reconciliation or an atomic boundary, and tests of late completion,
clear-data coordination, dismissal and reload. The temporary characterization
probe and output are `/tmp/ba/DictionaryPage.partial-audit.test.tsx` and
`/tmp/ba/dictionary-partial-repro3.log`; they are not counted as a fixed
regression and the temporary test is not in the suite.

The queue also caught exceptions thrown **after** the repository returned a
created term as if the database insert itself had failed. The Add term caller's
failure callback then removed the successful item from the in-memory dictionary.
The catch now surrounds only the repository operation; after a successful return
the queue records the saved term before invoking the callback. A thrown callback
still rejects to the caller and can be reported, but it no longer invokes the
insert-failure rollback. A queue test rejects the original implementation and
checks that a queued edit still reaches the saved term. A DictionaryPage
integration test uses a synthetic repository that retains the term it was given,
throws in the later checklist callback, and verifies the same item in the store
and after loading the repository's produced value. That test also failed against
the original catch scope. This does not verify SQLite or prove the ancillary
error message communicates the partial success clearly; those are still open.

The partial-add failure was also reproduced in the Chromium desktop preview at
360 × 380 and 800 × 600 with verified light and dark schemes. A temporary,
preview-only injection rejected the synthetic second item's repository call;
the first synthetic item appeared in the preview dictionary, the error snackbar
appeared, and reopening Add term showed a blank input in all four cases. The
[synthetic failure and reopen screenshots](../assets/437-dictionary-partial-failure/)
are evidence of the unfixed defect, not an after-fix or a native SQLite failure.
The 800px light failure image shows the first item; at 360px it is below the
initial viewport even though the probe found its input. The dark 360px and
light 800px failure images were inspected. The injected code was removed and
the served module checked for its absence after the run.

### Writing Styles picker names (preview, not native)

The default and per-app style selectors had no explicit accessible-name association. In Chromium's accessibility snapshot the controls appeared as `combobox: Polished`, `combobox: Notes`, and `combobox: Chat`, without identifying their purpose or application. The default picker now references its visible label. Each per-app picker references a visually hidden localized label containing the app name; a missing target gets a generic label. The same label names the opened listbox. The type requires either a visible or a supplied label, and all ten shipped locale catalogs contain the new messages. App names are not unique identifiers, so identical app names would still yield identical spoken names.

In a synthetic per-app preview fixture, keyboard open, menu bounds and Escape focus restoration passed for all three pickers at 360 × 380 and 800 × 600 in both color schemes (12 cases). Before/after screenshots and an after-fix keyboard GIF are in `docs/assets/437-style-picker-name/`; the GIF passed ui-capture validation and was visually inspected. This is an accessibility-tree change, so the stills cannot demonstrate the naming improvement. The fixture was temporarily switched to per-app mode and restored; no app mode or persistence behavior was changed. A screen reader, native Tauri, non-English rendering, long/duplicate application names and option selection in the browser were not verified. The 64 focused tests include naming, listbox linkage, selection/edit callbacks and translation completeness. Desktop TypeScript, targeted oxlint, locale extraction/sync and Fallow's new-only gate passed; inherited Fallow warnings remain. This entry is not a complete individual audit of the style picker or a whole-issue sign-off.

### Create a style from a writing-style picker

The picker rendered its “New style” entry through a wrapper that did not pass the props injected by MUI Select to its MenuItem. In a Chromium preview with per-app mode enabled, clicking it left the list open and did not open the wizard. It also appeared as a menuitem inside the listbox rather than an option. Rendering the MenuItem as a direct Select child restores Select's selection handler and option semantics; its existing create callback opens the wizard without selecting a style. Focused tests first failed on the missing option, then passed, including the per-app target ID and no unintended selection.

Home → Enter opened the create dialog from the default, Notion and Slack pickers in both schemes at 360 × 380 and 800 × 600 (12 synthetic preview cases); the name field received focus and the dialog rectangle fit each viewport. The earlier pointer click succeeded after the fix. `docs/assets/437-style-picker-create/` has the before-click screenshot, after stills and a validated, visually inspected keyboard GIF. The temporary per-app fixture was restored. Fourteen focused tests, targeted oxlint, desktop TypeScript and Fallow's new-only gate passed; inherited Fallow warnings remain. Native behavior, completing and saving the wizard, and actual screen-reader announcements were not tested.

**Still open:** custom-style edit buttons are nested in listbox options. In the preview, Tab from the open list closed it and restored focus to the picker rather than reaching the nested edit button; the accessibility snapshot exposed the nested button as part of an option. This is not resolved by the create fix. Audit a separate, keyboard-operable editing affordance and valid interaction semantics without sacrificing selection or pointer behavior; test on native and screen readers before marking this picker complete.

### Add term: partial-save damage limitation, not transactional recovery

The previous synthetic failure closed the dialog, rolled the failed item out of the optimistic list and lost the draft; see `docs/assets/437-dictionary-partial-failure/`. The dialog now waits for its producer, guards duplicate submission synchronously, and retains the complete draft read-only if a write or later callback cannot be confirmed. It stops before subsequent terms, focuses an inline warning, does not automatically retry, and asks the person to copy the text and check the dictionary before adding again. Both replacement fields are retained on an unconfirmed save. A current session closes on success; an older completion does not close or alter a reopened dialog. Pending controls keep focus on Add and prevent duplicate activation. Closing while pending requires a warning and confirmation; cancelling that confirmation keeps the draft. The warnings are translated in all shipped catalogs.

The integration test simulates an especially important ambiguous case: the second insert commits in a fake repository but its response rejects. The first two terms then exist in fake storage, the third is not sent, the complete draft remains copyable, and a subsequent mocked reload finds both saved terms. A separate mocked clear test starts a clear between writes and verifies no third repository call. These are not actual SQLite or Tauri fault injection, and the latter does not perform the database wipe. A four-case Chromium preview matrix injected a pre-write rejection, checked retained text, warning focus, read-only copy access and the discard-cancel path at 360 × 380 and 800 × 600 in both schemes. Temporary injection was removed. The after stills and inspected, validated GIF are in `docs/assets/437-dictionary-partial-recovery/`; the GIF depicts only that synthetic pre-write failure. At 360 × 380 focusing the warning scrolls the text field above view; it is reachable by keyboard or scrolling. A second four-case preview matrix held the synthetic second write indefinitely, verified the close warning, Cancel default focus and draft retention on cancelling, and closed the dialog after confirmation. A separate delayed-failure preview matrix verified that a failure while the confirmation is open leaves focus in that confirmation and moves it to the warning only after Cancel and the confirmation's exit; a regression test first failed without this guard. The matching pending-close stills and a validated, visually inspected pending-close GIF are in the same evidence directory. The GIF shows cancelling the confirmation to select the retained text, not completing a real save. This did not prove the held write was cancelled. No screen reader or native save was tested.

**This is damage limitation, not a complete fix or merge clearance.** Inserts are still separate, the application has no durable operation identity or authoritative outcome reconciliation, and the optimistic row may temporarily disappear even if the rejected operation actually committed. The person must manually compare copied input with the list; duplicate text and concurrent edits/deletes make that comparison ambiguous. Closing or leaving the page loses the in-memory draft. A pending save can be closed after a warning that it may still finish; an abort signal stops later batch items, but cannot cancel the write already in flight. A permanently hung write can still hold the local-data write gate and block clear until the underlying operation ends or the application restarts. Copying can fail or be unavailable. Do not claim retry safety, atomicity, native durability, or full data-clear concurrency coverage. A durable, reconciled transaction or equivalent explicitly partial design and the remaining scenarios in the audit queue are still required.

The focused post-change verification passed 75 tests in five files, desktop TypeScript and targeted oxlint. Repository formatting, 54 locked skills, Fallow's new-only gate and 801 CI-policy tests also passed; Fallow reported inherited warnings. A separate Turbo run completed 22/22 tasks with 5,825 desktop tests passed and 54 skipped, but files were edited while it ran, so it is **not** an exact-final-tree attestation. The wrapper then failed because it mistakenly invoked nonexistent `skills:check`; the correct `skills:verify` was run successfully afterward. The final delayed-confirmation-focus case and final code require a clean full rerun at a stable head. No hosted result can be inferred from local checks.

A subsequent clean, forced run at code and documentation commit `5cca314` passed all 22 Turbo lint/type/test/build tasks without cache; desktop reported 500 files and 5,826 tests passed, with 2 files and 54 tests skipped. Repository format, all 54 locked skills, Fallow's new-only gate and 801 CI-policy tests passed. Fallow continued to report inherited complexity and duplication warnings. Logs are `/tmp/ba/verification-5cca314-{turbo,format,skills,fallow,ci}.log`. This paragraph was added after that run, so it is not an exact-final-documentation-tree attestation. PR #454 remained at remote head `e69cb5a`, behind its base, with two failed full-diff standards checks when rechecked; those hosted results do not cover the local changes.

A further replacement-mode preview probe injected a pre-write failure in both schemes at 360 × 380 and 800 × 600. The warning received focus, both original and replacement values remained read-only and focusable, and Add was aria-disabled. Matching stills and an inspected, validated GIF are in `docs/assets/437-dictionary-partial-recovery/`. This is not a native or post-commit failure test. At the short height the focused warning scrolls the fields out of view; keyboard focus or scrolling reaches them. The injection was restored afterward.

A separate no-injection Chromium preview check added two glossary entries and one replacement at 360 × 380 and 800 × 600 in both schemes. Each dialog closed on success, the glossary opener regained focus, reopening showed an empty form, and the new values appeared in the in-memory preview list. Stills are in `docs/assets/437-dictionary-partial-recovery/`. The first replacement assertion incorrectly looked only for `input` elements; the destination is a textarea, and the corrected assertion checked both element types. This is not a real database or restart persistence test.

### Visible saving state in a short Add term dialog

A slow-success preview probe of the new waiting behavior found that at 360 × 380 the “Saving...” status was below the clipped DialogContent while the visible Add button merely looked disabled. The button now says “Saving...” during the pending operation, without dropping keyboard focus; the separate live status remains visually hidden. The normal Add label returns after an unconfirmed result. The targeted test failed against the prior source (`Add` rather than `Saving`) and passes with the change.

An injected 1.8-second delay exercised the pending and success transitions in verified light/dark at 360 × 380 and 800 × 600: the button retained keyboard focus and was aria-disabled, the draft was read-only, the dialog closed on success, and focus returned to Add. The before/after stills and an inspected, validated GIF are in `docs/assets/437-dictionary-saving-state/`. The delay was removed after capture. This checks the in-memory preview, not native persistence or screen-reader announcement. The earlier clean run at `5cca314` predates this label adjustment; focused tests, desktop types, targeted lint and Fallow's new-only gate were rerun for it, with inherited Fallow warnings.

### Tool-parameter info button target

The real ToolParamsTooltip's info trigger measured only 14 or 16 CSS pixels square in the permission-card catalogue. Its centered button now has a 24 × 24 CSS-pixel minimum while preserving the original icon sizes. The catalogue instruction now says to open the button rather than hover it. The component test asserts the minimum dimensions; 21 focused tooltip and permission-prompt tests, desktop and preview type checks, targeted oxlint and formatting, and Fallow's new-only gate passed. Fallow still reports inherited warnings. An initial attempt to run ESLint failed because this repository uses oxlint; the correct targeted check passed.

In Chromium, all five real tooltip triggers in the recreated permission-card catalogue measured 24 × 24 at 360 × 380 and 800 × 600 in both verified schemes. Four points inset 4 pixels from each trigger's bounding corners hit the button; clicking one inset point opened its dialog and Escape restored focus in all 20 cases. The rounded corners do not themselves hit at a 1-pixel inset, so the bounding box alone is not proof of a full square hit target or accessibility conformance. Before/after stills are in `docs/assets/437-tool-params-target/`; light 800 and dark 360 were inspected. Separate tooltip-catalogue checks verified keyboard opening, dialog bounds, Tab to Close, Escape and focus restoration across the same four configurations. Temporarily injected long JSON remained scrollable with PageDown and the dialog stayed within the viewport; the fixture was restored. The permission-card container is recreated, not the production layout, and no native or screen-reader behavior was established. This focused improvement is not a complete overlay audit or merge clearance.

Follow-up: the rounded 24-pixel bounding box did not contain a 24-pixel square. The minimum is now 30 × 30; its measured radius was 7 CSS pixels in the preview. Four points 3.1 pixels inside its corners hit the button for all five triggers in all four theme/viewport cases, and clicking one point and Escape restored focus. This probes points just inside a central 24-pixel square, not every point or every production layout. The matching `after-30-*` stills were inspected; the earlier `after-*` files show the intermediate 24-pixel version. The four-case keyboard catalogue check and 21 focused tests were rerun, as were targeted oxlint and formatting. The long-content injection check above was performed on the intermediate version, not after this six-pixel adjustment. Native, assistive-technology and whole-issue claims remain open.

### Independent editing action for writing styles

The earlier picker edit button was nested in a listbox option and was unreachable by Tab. Editing is now a separate, keyboard-focusable pencil menu next to each default or per-app picker. Its menu lists only editable custom styles, not managed or system styles. Opening the editor does not change the selected style, including when editing an unselected style. The listbox options no longer contain buttons. The edit control is absent when there are no editable styles, disabled with its picker, and its accessible name combines the edit action with the associated default/app label. Its menu carries the same name. The edit tooltip appears on keyboard focus, survives pointer departure while focused, and Escape dismisses it. A test for that last interaction initially failed: MUI deferred the mouseleave callback after `currentTarget` was cleared. Comparing against a button ref fixed it.

Adding another control exposed narrow-header and app-name collisions. The app-style list opts into a container-width layout that stacks its action below the heading at narrow widths; the live header and both measurement clones use the same rule, as does the empty-list header. Pickers also use smaller minimum widths in narrower viewports. In the preview a title-text/picker geometry sweep at 20px increments from 320 to 1200px passed at 100% and 125% CSS zoom after the layout change. This is not native OS scaling, localized long-title coverage, or an assertion about all intermediate widths. At 360px the synthetic Notion and Slack names fit; long app names can still truncate. Synthetic 14-row cases reached the collapsed header and opened its edit menu at 360 × 700 and 800 × 600 in both schemes. Opening then dismissing either the new menu **or the existing default selector** at a collapsed header returned the scroll position to the top in this browser probe; the cause and native behavior remain unverified. This is an outstanding interaction issue, not a passed scroll-preservation claim.

A 12-case Chromium preview matrix used Tab, Enter, menu Escape, reopening, Enter on Meeting notes and editor Escape for each of the three picker contexts at 360 × 380 and 800 × 600 in both verified schemes. The menu and editor fit, focus returned, and the selection text was unchanged. The New style keyboard flow was rerun in the same 12 contexts. A separate two-custom-style fixture tested pointer editing of a long-named unselected style in four scheme/viewport cases; the 320px maximum-width menu truncates long visible names while keeping their full accessible text, and opened the correct editor. Empty-list preview cases in both schemes and sizes checked the heading layout and Escape focus. All synthetic scenario changes were restored. The before picker state is in `docs/assets/437-style-picker-name/`; after stills and an inspected, validated keyboard GIF are in `docs/assets/437-style-picker-edit/`. The long-name still predates the final header-width adjustment; the menu cap and pointer probe were unchanged. One earlier GIF passed automated checks while showing the wrong picker, so it was discarded. In the final GIF the whole-frame inspection and extracted frames show the Notion edit menu, the Meeting notes editor, and focus return; it is a preview, not a saved edit.

Focused verification passed 98 tests in ten files, desktop TypeScript, targeted oxlint, formatting and Fallow's new-only gate; Fallow still reports inherited warnings. Some existing styling tests emitted jsdom canvas and React `act` warnings. The controlled tooltip regression and the three-header-container unit check are included. Screen-reader announcements, native Tauri/WebKit container-query behavior, real persistence, non-English label composition, duplicates with identical style/app names, loading state in the browser, and the collapsed-header scroll reset remain unverified. This resolves the observed nested-control keyboard obstruction in the tested preview, not the full picker audit or PR merge blockers.

A clean forced verification at commit `9ceb4ed` completed all 22 Turbo lint/type/test/build tasks without cache; desktop reported 500 files and 5,830 tests passed, with two files and 54 tests skipped. Repository format, all 54 locked skills, Fallow's new-only gate and 801 CI-policy tests passed. Six project-owned skills are unrecorded in the lock and Fallow retains inherited warnings; the build also reported large chunks. Logs are `/tmp/ba/verification-9ceb4ed-{turbo,format,skills,fallow,ci}.log`. This documentation update is later than that exact tested commit. A follow-up synthetic pointer probe of the collapsed-header scroll issue saw the scroll position move partway toward the top on opening the menu and to zero on Escape, in both schemes and both tested sizes; opening and dismissing the pre-existing selector also returned it to zero. It does not establish the cause or whether native WebKit does the same.

### Sticky-header action focus and scroll position

The collapsed-header reset above was traced in Chromium to focus returning to a control inside the sticky header while the scroller's `scroll-padding-top` reserved the same header height for list rows. Focusing the header control made the browser try to move it below its own sticky band. The live sticky header now offsets that inset with a negative scroll margin on its focusable descendants; when the short-window media rule makes the header non-sticky and removes the inset, the offset is also reset. The list scroller's inset remains in place. A regression assertion for the emitted sticky-header rules failed before the change and passed after it; this jsdom assertion does not establish browser geometry.

With a temporary 14-app preview fixture, at 360 × 700 and 800 × 600 in both verified schemes the edit menu and the existing default selector preserved the scrolled position through opening and Escape, and focus returned to the initiating control. The edit-menu probe also preserved its position in the same four cases at 125% CSS zoom; that is not native scaling. For example, at 800px the position remained 394px rather than changing 394 → 153 → 0. At 360 × 380 the header is deliberately non-sticky; focusing it scrolled naturally into view. In six scheme/size cases a subsequently focused list-row control was visible below the sticky band, or inside the short viewport when non-sticky. A separate 20-term dictionary fixture exercised Add → Escape at 360 × 700 and 800 × 600 in both schemes: position and opener focus were preserved. Fixtures were restored. The before/after stills in `docs/assets/437-header-focus-scroll/` were inspected in light 800 and dark 360; they show the synthetic style list before and after reopening the same header menu. The included pointer/Escape GIF shows the after behavior and was visually inspected, but **failed ui-capture caption OCR validation** due to background row text; click position and other automated checks passed. A second capture also failed OCR. Neither GIF is represented as validated.

Targeted verification passed 81 tests in ten files, desktop TypeScript, targeted oxlint, formatting and Fallow's new-only gate, with inherited Fallow warnings. A final tightened rule assertion passed separately. Earlier repository-wide verification at `9ceb4ed` predates this change. Native WebKit, screen readers, real OS scaling, other header action types and the exhaustive overlay audit remain unverified; this does not resolve the dictionary's separate partial-save risk or authorize merging.

### Dictionary batch insertion: prerequisite (later wired below)

A new Rust database helper can insert a supplied set of terms in one SQLite transaction. It is now exposed through a guarded Tauri command, generated bindings, the local repository, and the browser preview. At that checkpoint it was not connected to the Add term dialog; the later section records the subsequent wiring. The dictionary merge blocker is unchanged. Even after wiring, an atomic transaction alone would not answer whether a commit succeeded when its response was lost, provide a durable operation identity, make retry safe, or resolve a hung write's clear-data lease. Those require an explicit reconciliation and lifecycle design before use.

An isolated offline harness compiled the actual `domain/term.rs` and `db/term_queries.rs` against SQLx SQLite, using an in-memory database and the sandbox's previously unverified Rust toolchain/vendor payload. Six tests passed: four batch cases (all commit, existing-ID conflict rollback, duplicate-in-batch rollback, empty batch) and the two existing term-query tests. Removing the transaction in a mutation caused both rollback cases to fail; the original source was restored and tests passed again. Harness clippy and Rust formatting passed. This is not a packaged Tauri build, actual IPC, on-disk recovery, concurrent clear, cancellation, ambiguous-commit reconciliation, or verified-toolchain result. No visual behavior changed.

The command and repository bridge are tested separately from the UI: 47 preview runtime tests and four repository tests passed, including duplicate IDs, tombstone conflicts, malformed batches, no retry on rejection, and holding the write lease until invocation settles. The real desktop crate compiled and regenerated the bindings under the sandbox's unverified toolchain and reconstructed system libraries; this does not establish native IPC or packaged-app behavior. Preview validation and fake invocation tests do not establish durable storage or response-loss recovery. A hung invocation still holds the clear-data gate. At that checkpoint the command was not yet used by the dialog; see the later integration and its remaining uncertainty.

A subsequent isolated on-disk SQLite test applies the actual term migrations, commits a batch, injects an aborting trigger partway through a second batch, closes the connection, and reopens the WAL database. Only the committed rows remained; removing the transaction made the reopened database expose the supposedly rolled-back row. Seven actual-source query tests and isolated clippy passed after restoration. This is a clean close/reopen test, not a process crash, power-loss, SQLCipher production configuration, Tauri IPC, or reconciliation test.

### Dictionary glossary batch wired (supersedes earlier separate-insert observations)

The Add term dialog now sends glossary lines as **one** guarded native batch; replacement mode still uses a single insert. The glossary list is updated only after the entire batch returns successfully, avoiding editable optimistic rows whose inserts have not completed. The operation is tracked against dictionary reloads, and it holds the local-data lease until the invocation settles. Closing or unmounting cannot cancel a batch already sent: the existing warning remains, and the entire batch may finish. Duplicate lines retain distinct generated IDs. The prior descriptions of stopping after individual glossary writes describe historical behavior, not the current glossary path.

Eight DictionaryPage integration cases cover confirmed success and concurrent reload, pre-commit rejection, committed-but-rejected response, duplicate lines, checklist callback failure, clear waiting for the pending batch, close, and unmount. Alongside dialog, queue, repository, action and preview tests, 83 focused tests passed; desktop types, targeted oxlint, Prettier and the Fallow new-only gate passed (inherited warnings remain). No-injection Chromium preview checks passed glossary and replacement success, focus return and reset in both verified schemes at 360 × 380 and 800 × 600. Eight additional Chromium preview cases injected a rejection before or after the in-memory batch completed: all preserved the draft and focused the warning; the preview contained zero or all three values respectively, and exactly one batch was invoked. Injection was confined to the browser route; a first probe queried a second Vite module instance and was corrected to inspect the same preview transport. These are synthetic preview tests, not native IPC or a durable lost-response test.

**The merge blocker remains open.** A lost response still does not establish whether the transaction committed; there is no durable operation identity or authoritative reconciliation and no safe automatic retry. The existing warning asks for manual checking, which can be ambiguous with duplicate values or concurrent edits. A hung invocation can still block clear, and a discarded in-memory draft cannot be recovered. The isolated SQLite tests establish transaction behavior under their conditions, not packaged Tauri, crash/power-loss, SQLCipher production settings, screen-reader behavior, or end-to-end reconciliation. Do not treat the partial-save mitigation, this integration, or verification as merge clearance.

After the glossary integration, forced repository verification at code commit `fdccf71` passed 22/22 uncached Turbo lint, typecheck, test and build tasks; desktop reported 501 test files and 5,838 tests passed, with two files and 54 tests skipped. Repository formatting, 54 locked skill checks, Fallow's new-only gate and 801 CI-policy tests also passed. The six unrecorded project-owned skills, inherited Fallow warnings and build chunk-size warning remain. The native query harness and binding generator used an unverified sandbox toolchain; the Turbo run is not a packaged native/Tauri integration or a screen-reader test. The full-diff standards review, current hosted checks, independent review and the dictionary uncertainty above remain unresolved; this verification is not approval to merge.

A subsequent audit found a different false-uncertainty case: a confirmed insert could be reported as unconfirmed if the ancillary onboarding-checklist write threw. Checklist failures are now logged without turning a confirmed glossary batch or replacement insert into an uncertain save. The separate `createGlossaryTerms` producer also continues after that nonessential failure rather than aborting later values. Regression tests were observed failing before the fix; 38 focused tests, desktop types, targeted lint, formatting and Fallow's new-only gate passed afterward. Four Chromium preview cases injected a checklist failure for both glossary and replacement and verified success, focus return and reset; this is synthetic, not native fault injection. The full run at `fdccf71` predates this fix. Real repository/IPC errors still use the conservative uncertainty warning; this does not provide outcome reconciliation.

On an unconfirmed glossary or replacement save, DictionaryPage now starts a background dictionary refresh after releasing its mutation tracker, so a write that did commit can appear in the list when the person checks. The existing read-only draft and uncertainty warning remain; the read is not authoritative reconciliation and can race a write that has yet to finish. The refresh is not awaited by the warning, so a failed or hung read does not conceal it, and `loadDictionary`'s existing mutation/clear-generation guards apply. No automatic write retry was added. A regression test first demonstrated the missing refresh; tests now cover a fake commit-then-reject for both modes and a hung read. Eight injected Chromium preview cases (pre-write rejection versus committed-then-rejected batch, two sizes, both verified schemes) found zero or all three preview rows after dismissing the warning, without a second batch. These use an in-memory preview, not native fault injection. Focused suite: 87 tests passed; desktop types, targeted lint/format and Fallow new-only passed with inherited warnings. The full run at `fdccf71` predates this change. The merge blocker and hung-write clear-gate risk remain.

A further simulated late-commit test rejects the transport, allows the automatic refresh to return an empty list, and only then makes the fake write visible. The warning and read-only draft remain; a later explicit reload sees the rows and no retry was made. This demonstrates why absence from the first read cannot prove rollback. It does **not** establish what native Tauri does when its promise rejects before dispatch or before the Rust task completes. In that case the browser lease could be released while native work is still outstanding; the native generation is currently captured on command entry, so clear-versus-delayed-command ordering requires an explicit transport/fencing test and design, not an assumption that a rejected invocation has stopped. The clear-data safety/availability blocker remains open.

### Fence dictionary creates against delayed pre-clear IPC

The earlier clear-versus-delayed-command concern is now narrowed for dictionary **create** calls. While holding its browser write lease, the repository captures the native write generation before invoking either the single or batch create; the native command requires that generation and the actual insert acquires the existing native mutex with it. If a clear completes before a delayed create reaches Rust, its old token is rejected instead of being recaptured as current. A create already holding the mutex completes before the native clear obtains it. Preview now models a changing dictionary-write generation across clear and scenario reset, with stale create attempts rejected. The generation is process-local; no claim is made about requests surviving a full native process restart, other native write commands, or hostile callers. This fence does not release a browser lease for a hung invocation, make the save result known, or provide retry safety.

The isolated offline harness compiled the actual dictionary queries, fenced create helpers, native clear gate, and Term type: 14 tests passed. One test commits, clears, completes clear, then verifies both delayed old-generation single and batch writes fail while fresh-generation writes succeed. Mutating both helpers to capture the current generation instead caused that test to fail; source was restored and the suite passed. Harness clippy passed, but its toolchain/vendor provenance remains unverified. Repository tests check token capture, propagation, failed generation lookup and clear waiting; preview tests check stale token rejection after a synthetic clear. The focused suite passed 91 tests before the final preview refactor, then 54 preview/repository tests and desktop types passed afterward; targeted lint, formatting and Fallow new-only passed with inherited warnings. The actual desktop crate compiled and regenerated bindings under the reconstructed toolchain and sidecar override. Four no-injection and eight injected pre/post-write Chromium preview cases were repeated after wiring. These tests do not exercise real Tauri IPC, OS process death, encrypted storage, or full application data clear. Full verification at `fdccf71` predates the fence. The unresolved ambiguous-result, hung-write and native verification blockers still preclude merging.

### Other dictionary producers: unconfirmed is not proven failure

The separate `createGlossaryTerms` path is still sequential and is used by transcript auto-learn, the add-selection hotkey, and edit-watch proposals. A fake commit-then-reject test demonstrates that its `failed` count can include a term that actually exists, while it continues with later terms and temporarily removes the unconfirmed row from state. That is an unresolved data/reconciliation limitation, not a guaranteed rollback. The transcript editor no longer calls such terms definitely failed or presents a partial result as success: for any unconfirmed term it says the transcript was updated and asks the user to check the dictionary because words may have been added. The hotkey feedback no longer says “Please try again”; it says the selection may have been added and asks the user to check. Both messages are translated in the ten shipped catalogs. A log and result documentation now also describe this outcome as unconfirmed. No retry or atomicity is implied for these other paths.

Regression tests first failed against the old transcript messages; 93 focused dialog, action, lifecycle and translation tests passed after the change. Eight injected Chromium transcript-preview cases covered no confirmed terms and mixed confirmed/unconfirmed terms in both schemes at 360 × 380 and 800 × 600: the warning was visible and the close control remained hit-testable. This used a synthetic result, not a native failed write. The hotkey pill message and screen-reader behavior were not tested on native platforms; the pill's ability to display the complete translated warning remains unverified. Desktop types, targeted lint/format and Fallow new-only passed with inherited warnings. Full verification at `fdccf71` predates this change, and the merge blocker remains open.

The first auto-learn warning probe above checked the alert's box and hit target but **missed clipped text**: at 360 × 380 MUI's inner `.MuiAlert-message` was 117px tall inside an 81px viewport, while the focusable outer alert incorrectly reported no overflow. Visual inspection caught this. The alert now allows more vertical space and makes the focusable outer alert the scrolling container rather than leaving a nested scroll region. The [before/after stills](../assets/437-transcript-uncertain-feedback/) are synthetic dark 360 × 380 preview captures and were visually inspected. A real Chromium assertion failed against the prior inner clipping and passed after the change; a CSS-rule test also fails if the inner overflow override is removed. Eight injected warning cases passed for both schemes/sizes and mixed/all-unconfirmed outcomes, with no outer clipping for this English text. Four additional cases injected a much longer failure and verified End scrolls the focused outer alert to the bottom while Close remains hit-testable; eight existing success/failure feedback cases also passed. Focused suite: 94 tests, desktop types, targeted lint/format and Fallow new-only passed. Translated long strings, native WebKit and screen readers remain unverified; the fixed 35vh limit can still require scrolling, and this is not merge clearance.

The selection-hotkey warning has a further unresolved constraint. The shared native banner layout can elide it on a synthetic 200 × 86 dictation surface with a fixed 7px-per-character measure: it produces “Check your dictionary; / the selection may have…” and drops “been added.” A regression asserting full retention failed; a characterization test records this and also shows full retention at a 600px surface with the same synthetic measure. All 515 shared-pill Rust tests passed with the reconstructed offline toolchain. This is **not** evidence that a current native renderer uses a 200px physical canvas: for example, the GTK window is 600px wide while its dictation content is 200px, and real font metrics, window behavior, translations, durations, and other platforms were not exercised. It does show that layout success or `isVisible` is insufficient proof of message completeness, so actual native-platform and locale validation remains required before relying on this warning. No geometry or wording change was made on this evidence alone.

### Selection hotkey feedback follow-up

The selection handler now has focused coverage instead of relying solely on the underlying sequential-write test. A fake repository that persists and then rejects demonstrates that the handler shows the unconfirmed warning and performs no automatic retry, although its optimistic row is absent from state. Unexpected exceptions from the write path also show that conservative warning instead of only logging; failure to read the selection is reported separately because no insert was attempted. The uncertainty notice is marked as an error and requests eight seconds rather than the default 2.5 seconds. The native toast queue test verifies its severity, duration conversion, and ordering, but a later notice can still replace it immediately. Selection read failure, mixed outcome, duplicate, empty and overlength cases are covered in action tests. Ten locale catalogs include the new read-failure message; nine translations were not human-reviewed. These tests use mocks rather than an OS hotkey, clipboard selection, native pill, or production IPC. They do not show the notice is unelided in every locale, provide durable reconciliation, prevent a subsequent manual retry, or change the merge assessment.

### Confirmed transcript followed by an unconfirmed glossary operation

A new regression exposed a separate two-stage save defect: if the transcript update returned successfully but auto-learn subsequently threw, the old shared catch restored the previous transcript in memory and reported the entire save as failed. That could hide an already-confirmed correction and encourage a duplicate attempt. The save now separates the stages: only the transcript-update path uses the local fallback; after a confirmed transcript update, an unexpected auto-learn exception preserves the corrected transcript and returns an unknown unconfirmed-term count. The editor uses the existing “Transcript updated. Check your dictionary; some words may have been added” error feedback for both an unknown count and explicit unconfirmed counts. The action regression failed before the fix and passed after; a mutation removing the unknown-count UI branch failed its lifecycle test. Five focused files passed 96 tests, desktop types, targeted lint/format and Fallow new-only passed (inherited warnings remain). Two injected Chromium preview cases displayed the unknown-count warning and preserved a hit-testable Close button at 360 × 380 in both schemes; these do not exercise native writes. A rejected **transcript** update may itself have committed before its response was lost: its local rollback and raw error are still not reconciliation, and retry safety is not established. The same applies to in-flight/hung work, restart durability and the separate dictionary producer paths.

### Unconfirmed transcript write: retain the current draft

At the time of the preceding mitigation (superseded in part by the mounted-editor guard below), the residual transcript-write issue had a limited UI mitigation. Once a persistent update has been attempted, a rejected response is classified as unconfirmed, including a test double that commits and then rejects. The current editor retains the correction in a selectable read-only field, shows a non-dismissible warning that the write may still complete and another save may overwrite changes, and blocks another save in that editor session. A completion from an earlier session does not lock a newer editor and uses a different warning that does not ask the user to copy a draft that is no longer available. A native update rejection is still locally rolled back in state, so the warning is not a claim about the actual database. The draft and lock are in memory: closing/reopening or restarting discards them, and there is no durable operation receipt, authoritative status lookup, or protection against a late write overwriting a newer edit. Closing while the invocation is still pending can also lose the draft. This is a mitigation, **not** safe retry or reconciliation.

Five focused files passed 99 tests, including a mocked commit-then-lost-response, retained draft, retry block and earlier-session race; a mutation making the field editable failed the dialog test. Four injected Chromium preview cases at 360 × 380 and 800 × 600 in both color schemes verified selectable text, disabled Save, a keyboard-scrollable alert and an unobstructed Close control. The [dark narrow still](../assets/437-transcript-unconfirmed-save/preview-dark-360.png) was visually inspected; the tall warning leaves limited editor space at that viewport. These are synthetic, not native IPC, persistence, screen-reader, translated-layout or OS hotkey tests. The two new notices were translated into all shipped catalogs but the nine non-English versions have not been human-reviewed. Desktop types, targeted lint/format and Fallow new-only passed, with inherited warnings; full verification and the merge assessment remain outstanding.

Follow-up locale geometry probe: in a synthetic Chromium preview at 360 × 380, all ten locale catalogs rendered their own unconfirmed-transcript warning. The alert was keyboard-focused and End brought the final glyph into its viewport; Save was disabled and Close remained hit-testable. German, French and Italian needed a small scroll; this confirms neither translation quality nor screen-reader/native WebKit behavior. Onboarding tips intermittently covered the pointer target in the initial fixture; the completed probe opened the menu using keyboard focus and Enter rather than suppressing the tips.

### Verification at `e50168f`

Forced Turbo verification (`lint`, `check-types`, `test`, `build`, concurrency 1) completed 22/22 tasks uncached. Desktop reported 504 files and 5,863 tests passed, with 2 files and 54 tests skipped. Root Prettier check, 54 locked skills (six project-owned skills remain unrecorded), 801 CI-policy tests and Fallow new-only passed; inherited Fallow and build warnings remain. This verification does not exercise packaged native IPC, real screen readers, production SQLCipher, failure recovery, crash/power-loss, or the unresolved coordination risks above. At the same check, PR #454 still pointed to remote `e69cb5a4`, was behind its base, and had two failed full-diff standards checks. Local work is not represented by those remote checks; it is not merge-ready.

### Actual batch helper: process termination after commit

An additional test exercises the actual `insert_terms_atomically` source and real terms migrations in an isolated on-disk WAL database. A child process inserts two rows, signals only after the batch helper returns, keeps its database pool open, and is forcibly terminated before a caller could receive a response. Reopening the database found both rows. The isolated source harness passed 15 tests, with one child-only test ignored by the parent and explicitly launched by the process test; the termination scenario passed ten extra repetitions. Removing the child insert made the regression fail. Harness clippy and Rust formatting passed under the reconstructed offline toolchain (provenance still unverified). This narrows the earlier clean-close-only limitation: it is process termination **after** the SQLite commit in an isolated Linux harness, not a packaged Tauri IPC failure, production SQLCipher, a crash during commit, power loss, or proof that the caller can reconcile the result. No operation ledger or recovery UI is wired into the app, so retry safety and merge readiness remain unresolved.

The isolated actual-source harness now also terminates a child **before** commit, after one row has been inserted into an open transaction using the same extracted INSERT helper as the production batch. Reopening the WAL database found no rows. The pre-commit test manually holds that transaction; it does not interrupt the full batch helper itself. The post-commit case still calls the full helper. The shared INSERT extraction preserves the batch's single transaction and is covered by the existing batch/rollback tests. The harness passed 16 tests plus one child-only ignored test invoked by the two process tests; both kill scenarios passed ten additional repetitions. A mutation that committed the first row before termination made the pre-commit assertion fail. Harness clippy and formatting passed under the same unverified toolchain. These are isolated Linux process-termination tests, not SQLCipher, packaged app crashes, power-loss, during-COMMIT fault injection, or reconciliation evidence.

### Repeated selection hotkeys while a write is pending

A focused counterexample showed that two selection hotkey events can both pass the state-only duplicate check before the first optimistic term is published. The handler now keeps a renderer-local, case-normalized in-flight set: a second request for the same selection is ignored until the first settles, without falsely saying an optimistic row is already saved. Different selections are not serialized by this guard. Action tests and a test using the real `createGlossaryTerms` path with a delayed repository double verify one insert; removing the guard makes the integration counterexample fail. Six focused files passed 95 tests; desktop types, targeted lint/format and Fallow new-only passed with inherited warnings. This is not durable deduplication: the entry is removed after a rejection, a hung operation can keep it indefinitely, other producers/renderers are not covered, and a later manual retry after a lost response may still duplicate a committed term. No native OS hotkey, real transport, screen-reader or packaged persistence test is implied. Full verification at `e50168f` predates this change; the merge blockers remain.

### Dictionary row: unconfirmed edit or delete response

The row now shows a 12-second error snackbar saying that an unconfirmed dictionary change may already have happened or may happen later, rather than presenting only a raw exception. The warning is deliberately conservative even when failure occurred before dispatch, and the logged line omits the raw error because it could contain dictionary data. Repository doubles that persist an edit or delete and then reject verified the warning; replacing it with the previous error-only behavior made both tests fail. Seven focused suites passed 83 tests, and type checking, targeted lint/format, and the Fallow new-only gate passed with inherited warnings.

In browser preview, request-intercepted JavaScript injected an error after the preview repository returned from an edit or delete. Both cases were exercised in light/dark at 360×380 and 800×600; the English text and all text fragment bounds were visible within the viewport. The dark narrow update still was inspected: [preview-dark-360-update.png](../assets/437-dictionary-row-unconfirmed/preview-dark-360-update.png). A separate dark 360×380 probe exercised all ten actual locale messages and found their text within viewport bounds; it observed the English warning still visible at 5.5 seconds and the toaster inside an `aria-live="polite"` region. These probes use Chromium preview and injected failures, not native IPC, screen readers or translation review. The snackbar is temporary and can be dismissed; it does not retain a lost draft, prevent later edits or deletes, or establish the outcome. A read may precede a late write. The dictionary reconciliation blocker remains open.

### Base refresh: silver-white audio surfaces

The local branch was merged with base `d07e71d`, which changes the light surface ladder and dependency lockfile; earlier cream-light screenshots are historical, not current-theme evidence. The inherited audio thumb test incorrectly required both schemes' level-one surface to be non-white, so it failed against the new intentional white light surface. The test now still checks the actual thumb fill against each distinct scheme token; replacing the implementation with a literal white fill fails against dark. Four focused slider/theme/audio suites passed 44 tests under Node 24.24.0.

Chromium preview after reinstall and server restart exercised keyboard focus on both audio sliders in light and dark at 360×380 and 800×600. Their labels were within the dialog viewport; computed thumb fills matched the current white and onyx surface tokens. A separate narrow pointer-drag probe reported no dialog scroll movement and values changed in both themes. The light 360 still was inspected: [base-audio-silver-light-360.png](../assets/base-audio-silver-light-360.png). This is a targeted preview check, not a full re-audit of all overlay states, all themes or native platforms. Earlier screenshot evidence needs reassessment against the changed light design.

### Administrator permission declined: keyboard access to the explanation

In a temporary component harness using the production theme and actual `ElevationDeclinedDialog`, the German explanation at 360×380 continued below its visible scroll area, but only the two actions were reachable by Tab. The inspected [before still](../assets/437-elevation-explanation/before-de-light-360.png) ends at “möglicherweise nicht in” although the remaining warning concerns administrator-run apps. This was a synthetic declined-UAC state, not a real Windows prompt. The explanation is now a focusable region named by the dialog title, and the dialog references the explanation as its description; the safe “Launch normally” action remains initial focus. The region uses the existing focus-outline token.

A 125%-zoom counterexample exposed a second issue: the available scroll viewport could be shorter than its padding, so End scrolled the last line above the visible box. A compact margin and bottom inset for short/narrow windows give the text room. [Before](../assets/437-elevation-explanation/before-light-zoom-125.png) and [after](../assets/437-elevation-explanation/after-light-zoom-125.png) show the same English synthetic state after keyboard End at 360×380, 125% CSS zoom. Removing the compact sizing made the browser geometry test fail again; removing `tabIndex` made the component regression fail.

In Chromium, actual translations for ten locales at 360×380 in each theme were opened from a focused trigger; Shift+Tab reached the region, End exposed the final text fragment, the focus outline was present, the next action remained hit-testable, and Escape restored trigger focus. English and German also passed at 360×380/125% CSS zoom and 800×600/100% in both themes; buttons were hit-testable. The [German light after still](../assets/437-elevation-explanation/after-de-light-360.png) was inspected. Five focused test files passed 71 tests before the second action-dispatch regression was added; the two direct component tests then passed. Native Windows UAC, actual OS zoom, Windows WebView, screen readers, all locales at 125%, and the quit/relaunch operations were not exercised; this is not a full individual audit of the pre-init flow.

### GPU migration guidance: short-window keyboard scrolling

The earlier GPU check verified paper bounds and Escape, but did not verify the long explanation. Repeating the real header-trigger path in Chromium preview at 360×380 with a synthetic GPU identifier exposed a 446px content area inside a 118px viewport. End on the initially focused dialog and on its first action left the content at scrollTop 0; the migration steps were not keyboard reachable. [The before still](../assets/437-gpu-guidance/before-light-360.png) records that state. The content is now a title-labelled, focusable region with the established focus ring and compact short-window sizing. The download and Later callbacks remain separate; the unit test asserts both and fails if the region's tab stop is removed.

With the same synthetic GPU identifier, Chromium used keyboard navigation to enter the region, scroll to the final list item and dismiss with Escape. All ten locale strings passed at 360×380 in both themes; English and German additionally passed at 125% CSS zoom at 360×380 and at 800×600 in both themes. Final text fragments and button centers were within the viewport; the button centers were hit-testable and trigger focus returned. [The light after still](../assets/437-gpu-guidance/after-light-360.png) was inspected. The preview-only eye control overlaps the far right of the download button in that still; center hit-testing does not prove its entire target is clear in preview. Five focused files passed 28 tests, with types, targeted lint/format and Fallow new-only passing with inherited warnings. The external link was mocked in the unit test and not opened in the browser. No real GPU installation, native WebView, screen reader or full migration flow was exercised.

### Update release notes: keyboard scrolling

A separate Chromium component harness seeded synthetic long Markdown release notes at 360×380. Initially the content measured 634px inside a 176px viewport; End on the initially focused dialog did nothing, and Tab jumped to the history button near the bottom rather than offering keyboard scrolling through the intervening prose. The [before still](../assets/437-update-notes/before-light-360.png) shows that later tab stop, not a complete traversal. The update dialog now exposes its title-labelled content as a focusable region, with a visible tokenized focus outline and compact-window sizing. It preserves history, Later and Update controls and existing downloading dismissal policy. The component test was red before the fix and fails if the region tab stop is removed.

In the synthetic component harness, Chromium passed twelve cases: light/dark, ready/downloading, and 360×380, 360×380 at 125% CSS zoom, and 800×600. End revealed the final linked note, Tab reached its link and the history control, ready-state Escape closed and restored focus, and downloading-state Escape left the dialog open with actions disabled. The [after still](../assets/437-update-notes/after-light-360.png) was inspected. Five focused files passed 30 tests; TypeScript, targeted lint/format and Fallow new-only passed (with inherited warnings). English synthetic notes only were tested; this harness does not verify an actual update, network install, native WebView, translated layout, screen reader, or navigation to the synthetic link.

A full forced serial Turbo run at `ac5116c` (before this update-dialog change) passed 22/22 uncached tasks under Node 24; desktop reported 507 files and 5,886 tests passed, with two files and 54 tests skipped. It covers the preceding GPU and elevation fixes, not this later change.

### Permissions-needed dialog: narrow rows and keyboard access

In a Chromium component harness with synthetic macOS-like restricted microphone and accessibility states, the 360×380 dialog placed both row content and Enable buttons into a narrow, unshrinkable horizontal stack. The [before still](../assets/437-permissions-layout/before-light-360.png) shows the heading and button broken into single characters and clipped. The explanation was 1,220px high in a 234px scrollport; End on the initially focused dialog did not scroll. The two enable controls also both had the same accessible name. These are fixture observations, not a real OS permission prompt.

The row now uses a two-column compact layout with the enable control below its details, wraps status chips, and allows the detail column to shrink. The dialog has compact-window sizing and a title-labelled focusable scroll region. Each enable button references its own label and its permission heading; existing permission labels and instructions are still English-only and have not been translated by this change. Compact warning and restart alerts wrap their actions to avoid reducing the message to a few characters per line. The [after still](../assets/437-permissions-layout/after-light-360.png) and [German listener-retry still at 125%](../assets/437-permissions-layout/retry-de-125.png) were inspected; the latter demonstrates that focus can scroll to the retry control, not that the entire warning is visible simultaneously.

The synthetic Chromium harness completed 36 theme/locale/size/state cases: all ten catalogs in both schemes at 360×380 with restricted permissions, and English/German in both schemes with restricted and listener-retry states at 360×380 with 125% CSS zoom and at 800×600. It checked a focusable region and outline, distinct accessible action names, enabled action center hit tests and Escape remaining blocked; the last explanatory text fragment was checked horizontally, not vertically in the longer retry state. A further four English/German light/dark 125% cases focused and hit-tested listener Retry and, after a synthetic state transition, Restart; warning message widths were also measured. Component tests verify the region and names and that a mocked microphone request disables only its own button while pending and updates the chosen permission. Removing the region tab stop made the test fail. Five focused suites passed 12 tests, and types, targeted lint/format, and Fallow new-only passed with inherited warnings. The first Fallow run coincided with the temporary harness and flagged it as dead code; the rerun after cleanup passed. Actual permission requests, OS settings, real listener recovery, restart, native WebView, translated permission labels and screen-reader announcements remain unverified.

### Feature introduction: short-window reading

A Chromium component harness forced the feature-date gate open by intercepting the feature utility module; it did not simulate an eligible real account. At 360×380 the first page was 686px high inside a 240px scrollport. End while the dialog initially held focus left scrollTop at zero, so keyboard users could not traverse the introduction before Next. The [before still](../assets/437-feature-introduction/before-360.png) records the opening view. The content is now a named, focusable region with a tokenized focus outline and compact-window paper sizing; existing page actions and the practice-field autofocus are unchanged. [The after still](../assets/437-feature-introduction/after-light-360.png) was inspected.

The forced-gate harness passed 28 Chromium cases: ten catalogs in both themes at 360×380, plus English/German in both themes at 125% CSS zoom and 800×600. Keyboard End revealed the last introduction fragment; Tab reached a hit-testable Next button and Enter advanced. A pointer Back returned to the introduction. The unit regression was red before the change and after a tab-stop-removal mutation; five focused suites passed 23 tests, TypeScript and targeted lint/format passed, and Fallow new-only passed with inherited warnings. The later wizard pages, actual account eligibility, persistence of dismissal, native WebView, screen reader and native hotkey/provider interactions are not established by this matrix.

After the permissions change, a separate English Chromium width sweep from 320 through 800px (including 480/481px) found the microphone heading remained wider than 65px and did not overflow its own box. This narrow assertion is not a full layout audit across that width range.

Full forced serial Turbo verification at `5254122` under Node 24 passed 22/22 uncached lint, typecheck, test and build tasks. Desktop reported 508 files and 5,890 tests passed, with two files and 54 tests skipped; the build emitted a chunk-size warning. This covers the permissions and feature-introduction changes above but is not a native, accessibility-technology, hosted-CI or review substitute.

### Unconfirmed transcript save: mounted-editor guard across reopen

The earlier behavior allowed Cancel to discard the only selectable draft after an unconfirmed save; an earlier write that rejected after reopening the same transcript also left the newer editor able to save, despite the warning. These are separately characterized by red/green component and lifecycle tests. The current editor now keeps an in-memory set of unconfirmed transcription IDs for the lifetime of this mounted hook. Reopening an affected ID shows the existing conservative warning and disables Edit; if an older response rejects while the same ID has a newer draft open, the draft is retained read-only and Save and Cancel are disabled. Unrelated transcript IDs remain editable. Cancel is also disabled for a current-session unconfirmed save so it cannot silently discard the selectable correction; Close remains available and can still discard it.

The set retains IDs, not transcript text. It deliberately has no timer or “retry” that pretends the old native write cannot arrive. This is an availability tradeoff: the details editor for that ID stays blocked while this hook stays mounted, with no reconciliation or in-place resolution. It is **not a durable guard**: unmount, app restart, another renderer, other write paths (including retranscription), clear/reset and an already-dispatched operation are outside it. A closed draft is not recovered. A warning cannot prove whether the native database committed or prevent a later write from overwriting another producer's changes. Durable recovery, privacy, cross-producer ordering and packaged IPC remain blocking work.

Lifecycle tests cover rejection before close, while closed, and after switching IDs, preservation of a newer draft for the same ID, and a separate ID remaining editable. Removing the ID-set insertion made all three reopen regressions fail. Five focused suites passed 121 tests; TypeScript, targeted lint/format, and Fallow new-only passed with inherited warnings. In injected Chromium preview, 22 theme/locale/size cases (ten locales in both themes at 360×380 and English in both at 800×600) verified the current draft is selectable, Cancel/Save are disabled after the synthetic rejection, and reopening the same row displays a non-dismissible warning with Edit disabled. [The dark reopened still](../assets/437-transcript-reopen/reopened-dark-360.png) was inspected. The injection throws rather than exercising a real native response; actual persistence, screen readers, translation quality and other producers were not tested.

A follow-up lifecycle test exposed another warning gap: if the editor hook unmounted while a save was pending, its `open` ref remained true and a later success or unconfirmed rejection was sent to an unmounted component rather than the global snackbar. The layout-effect cleanup now marks that session closed and advances its identity. Red/green tests cover both outcomes and an open React StrictMode editor; the latter still receives its own result. The global notification is transient and can be replaced, and the ID guard and draft still do not survive unmount; this is not recovery or native-transport evidence.

The same audit found two auto-learn action log statements interpolating raw rejected errors, which can contain transcript text or learned terms. They now log only generic event descriptions. Injected error tests failed before and pass after, while the unconfirmed error retains its cause for existing callers. This covers those two log calls only, not every possible downstream error sink or a complete privacy review. Five focused suites passed 126 tests; TypeScript, targeted lint and Fallow new-only passed with inherited warnings. A first format check failed on the lifecycle test; formatting and a repeat check passed. No visible UI change was made by this follow-up.

### Backup and restore dialogs: synthetic preview scroll and compact layout

The newly integrated dialogs expose a title-labelled, keyboard-focusable body in
every phase. At narrow widths the footer hint wraps above the buttons; a compact
short-screen frame reduces the title, rail, and outer margins. Restore's typed
confirmation now follows its warnings inside the scrolling review body instead
of consuming fixed footer height. This retains the confirmation requirement.

In the Chromium synthetic preview, English create and restore initial and
second steps were tested in both themes at 360×380, at 360×380 with CSS zoom
1.25, and at 800×600: 24 phase checks. The checks exercised End scrolling,
body and footer geometry, and enabled footer hit testing. Restore review also
accepted the confirmation and enabled its action; it did not execute restore.
A light-theme pass at 360×380 and zoom 1.25 exercised the same two steps in all
10 locales (40 phase checks), including confirmation entry. At 360×380 before
these changes the initial bodies measured 51px and 32px, and Portuguese review
at 1.25 zoom shrank to 42px; the latter measured about 109px after compaction.
At 360×380 and zoom 1.25, an English synthetic create operation was also
cancelled and completed in both themes; busy close was disabled, the result
body scrolled, and Done closed the dialog. A synthetic restore cancellation in
both themes reloaded the preview and left the cancellation message in session
storage; it was not visibly displayed by the preview, which does not mount the
normal desktop side effects. This does not verify native cancellation or its
notice. A keyboard-focused body showed a visible outline in a light-theme check. The preview eye can overlay parts of
the UI; browser hit checks are limited to the tested points and do not
represent the native shell. Dialog tests cover
region naming, keyboard focus and placement of confirmation in review. Neither
these checks nor the synthetic picker prove screen-reader, OS picker, encrypted
backup, real Tauri, all zoom/viewport combinations, restore operation/result phases, or
translation quality.

At 360×380 with CSS zoom 2, the fixed title, rail, body and footer initially
extended past the visible dialog, with actions offscreen. A narrow-container
fallback now lets the whole paper scroll and stacks the buttons. Chromium
checks covered both initial and second steps in English light/dark and
Portuguese light; End and Home reached the bottom and top of the paper in an
additional English keyboard check. This depends on CSS container-query support;
older system WebViews and actual browser zoom were not tested. The fallback
changes the scrolling container, so screen-reader and native-WebView checks
remain important.

Synthetic screenshots (not native, with the preview control visible):
[create light](../assets/437/backup-create-review-light-360x380.png),
[create dark](../assets/437/backup-create-review-dark-360x380.png),
[restore light](../assets/437/backup-restore-review-light-360x380.png), and
[restore dark](../assets/437/backup-restore-review-dark-360x380.png).

The preview runtime additionally rejects clear while a restore owns its gate,
and invalidates an in-flight restore when a scenario reset advances the
synthetic generation. A regression tests that a superseded restore cannot
release the next restore's gate; removing its generation-conditional cleanup
made that test fail. This is preview isolation only, not durable native fencing.

### Diagnostics dialog: scroll and in-flight export

In the synthetic Chromium preview, the Diagnostics dialog's long content had
no keyboard tab stop and End did not scroll from initial dialog focus. At
360×380 the Processing rows were below the visible body; at CSS zoom 2 the
footer was clipped. The body now has a title-labelled keyboard focus target;
the compact frame and narrow-container fallback expose the footer and allow
the whole paper to scroll when needed. Home/End and the Close button were
checked in both themes at 360×380 with CSS zoom 1, 1.25 and 2; a light-mode
1.25 pass also covered all ten locales. The page trigger was invoked
programmatically because an unrelated preview tip intercepted pointer clicks,
so these runs do not verify reaching the dialog by pointer. The preview eye
also obscures part of the lower-right area at high zoom. Container-query support
in older native WebViews and real screen readers remain unverified.

Two synchronous Download activations previously entered the export twice
before React committed the disabled state. A mounted-instance ref now gates the
operation immediately. The Close button remains usable while export continues,
matching Escape and avoiding trapping a person if the native operation hangs;
reopening that mounted instance keeps Download disabled until settlement. Focus
moves to the named content region when Download becomes disabled. Tests cover
same-turn duplication, Escape/reopen, and error/retry; removing the synchronous
guard makes the duplicate test fail. A synthetic delayed-preview operation in
both themes also checked dismissal, reopen while pending, and re-enabling.
Closing does **not** cancel the export; an unmount/restart is not covered by the
in-memory guard. Actual export, the log-folder action, success/error delivery,
real OS picker and any sensitive data in a support bundle were not verified.
The title action now says “Open logs folder”; mock tests cover its path and
error feedback. The new translations need independent language review.

Source inspection found that the exported diagnostics text includes a name,
email and user ID, and that the ZIP includes log-directory files. UTF-8 logs
are passed through a targeted sanitizer. A follow-up replaces each non-UTF-8
log's contents with an omission marker instead of copying unsanitized bytes;
the dialog also warns about this omission. The account/log warning does not
establish complete sanitization or prevent sensitive data from appearing in the
archive. A standalone Rust harness compiled the actual extracted archive writer
and sanitizer and checked a synthetic ZIP with valid and invalid UTF-8 logs:
37 tests passed; a mutation that copied lossy unredacted content failed the ZIP
test. This is not a packaged Tauri or OS-picker test.

A further change holds the logs directory capability and opens regular-file
leaves no-follow, validates archive entry names, fails rather than silently
reporting success when directory enumeration fails, and stages the ZIP next to
its destination before replacing it. It refuses a destination in the logs
directory, including an ordinary symlink alias, so the exporter cannot collect
its own staging file. A standalone harness compiled the actual writer and
sanitizer: 54 tests passed, including a simulated enumeration/open leaf swap,
unsafe filenames, destination symlinks, partial-write/publish failures and a
real synthetic ZIP; changing no-follow to follow failed the swap test. The
harness also passed Clippy with warnings denied. The reproducible
[isolated harness](../prototypes/diagnostics-export-harness/README.md) imports
the production source and uses a separate lockfile. Its registry package
versions and checksums now match entries in the desktop lock. The offline
`zlib-rs 0.6.9` source was recovered from a third-party vendor tree: its
manifest claims the locked package checksum and 50 source/license files match
Git blobs in upstream tag `v0.6.9`, but the complete original `.crate` archive
checksum was not independently verified. Cross-target `cargo check --tests` of the isolated source passed for Windows
MSVC and Apple Silicon macOS using the locally supplied Rust 1.88 standard
libraries; these are compilation checks, not runtime or packaged-app tests,
and reconstructed toolchain provenance is not independently verified. The staging file can remain after process death,
may contain account details, and replacement has not been proven durable under
power loss. Root-directory replacement races, hard links, complete redaction,
real log rotation and platform-specific filesystem behavior need further
review. A follow-up also treats the full `Received transcript:` payload as sensitive:
the former preview-only rule leaked other text fields and a truncated preview
in synthetic tests. This intentionally removes length metadata from those
legacy records. The standalone tests cover those cases and a synthetic ZIP;
removing the block label makes the ZIP regression fail. Record-boundary
spoofing and unrecognized log formats are not solved by these targeted rules.
A substantive privacy review of the export remains open.
In an English keyboard check, Escape returned focus to the trigger at CSS zoom
1 and 2.

After the omission notice, synthetic Chromium at 360×380 passed Home/End,
close hit testing and Escape in both schemes at CSS zoom 1, 1.25 and 2. All ten
locales passed the 1.25 layout and translated-notice horizontal-geometry checks.
Translation quality, screen readers, actual zoom and native WebViews remain
unverified.

Synthetic before and after captures (preview data only):
[before light](../assets/437/diagnostics-before-light-360x380.png),
[after light](../assets/437/diagnostics-after-light-360x380.png),
[before dark](../assets/437/diagnostics-before-dark-360x380.png), and
[after dark](../assets/437/diagnostics-after-dark-360x380.png).

### Model-picker placeholder localization

Source inspection found that the OpenAI-compatible and generic provider model
inputs still hard-coded the English “Select or type a model” placeholder, even
though the shared picker already used a translated catalog entry. Both now use
the existing message. A German-provider component test and a generic-picker
translation-double test failed before the change and pass afterward; the
catalog completeness test requires that entry in every supported locale. This
covers the placeholder only, not a live provider, every picker state, or the
quality of the translations.

### Delete account: pending focus and failure feedback

A request-intercepted Chromium preview reproduced two problems without carrying out deletion. When the action became natively disabled, keyboard focus moved outside the dialog paper; on failure, the global toast covered the destructive action at 360 × 380. The [before](../assets/437-delete-account/before-error-dark-360.png) and [after](../assets/437-delete-account/after-error-dark-360.png) dark narrow stills were inspected. The action now retains focus and exposes busy/disabled semantics while the synchronous guard rejects duplicate activation. Errors remain in a dialog alert, with a named keyboard-focusable content region; an old session's failure falls back to a global notification rather than contaminating a reopened dialog. An incomplete cleanup now reports an unconfirmed outcome and possible partial removal instead of asserting success or encouraging blind retry.

Intercepted pending and pre-deletion error paths were checked at 360 × 380 and 800 × 600 in both themes: focus stayed inside when pending, Enter/Escape did not dismiss, the error was visible and the action hit-testable; Home/End scrolled the named region at the narrow size. The interceptor blocked the flow before acquiring a lease or invoking deletion; neither real deletion nor successful cleanup was exercised in Chromium. Focused component and locale suites passed 63 tests, including old-session failure and recovery-marker cases; tests for the new alert and region failed before their fixes. New translations need human review. Native behavior, screen-reader announcements, non-English geometry, failures after native cleanup begins and safe reconciliation of ambiguous cleanup remain unverified. This is not a complete audit or merge clearance.

### Manual style menu and short-window onboarding tips

The manual Add Style menu had no accessible name. It now references the localized trigger, and a regression fails without that relationship. With populated preview data, Chromium keyboard Home/End, arrow navigation to the separate edit action, Escape focus return and opening (but not saving) the custom-style editor passed in both themes at 360 × 380 and 800 × 600. Pointer toggling of the synthetic custom style off/on and editing it also passed in those four combinations. These use preview data, not native persistence.

The pointer check initially found an independent obstruction: the writing-styles onboarding tip covered the center of Add Style at 360 × 380 and 800 × 380. At 360 × 380 its 356px paper also extended 12px off the left edge. The [recreated before still](../assets/437-tip-compact/recreated-before-dark-360.png) uses temporary CSS overrides on the current preview to restore the old dimensions; its pointer hit test reproduced the obstruction. The [after still](../assets/437-tip-compact/after-dark-360.png) was inspected. Live onboarding tips now cap width, shorten the decorative header and cap height on short windows; their title-labelled region can be keyboard-scrolled. The compact design does hide part of the body until scrolled, a deliberate tradeoff that needs design and assistive-technology review.

In synthetic Chromium at 360 × 380, the five onboarding-tip routes in both themes fitted the viewport, accepted Home/End (scrolling where content overflowed), and allowed pointer dismissal. The writing-styles tip additionally passed these checks in all ten shipped locales in light mode, plus dark English; its Add Style center was hit-testable. These are preview, not Tauri, screen-reader, real OS scaling or all-page collision tests; a floating tip can still cover other content. Eight focused suites passed 64 tests, TypeScript, targeted oxlint/format and Fallow new-only passed with inherited warnings. Regressions fail if the compact-stack height cap or menu fallback is removed.

**Scaling follow-up:** Chromium with `html { zoom: 2 }` at 360 × 380 initially placed the tip and its dismiss button partly outside the viewport, and the manual menu overflowed. The tip stack now constrains its size relative to its available area. The manual menu opts into a small-container fallback, giving its paper viewport-relative bounds rather than relying on the anchor's unadjusted coordinates. In Chromium preview, CSS zoom 1.25 and 2 tip checks passed in both themes; CSS zoom 2 menu keyboard edit and scroll checks passed at 360 × 380 and 800 × 600 in both themes, and pointer toggle/edit passed at 360 × 380. All ten locales passed a light 360 × 380 CSS-zoom-2 tip-scroll and menu-End/Escape check. The inspected [tip](../assets/437-tip-compact/zoom-200-dark-360.png) shows only part of its title before scrolling, and the [menu](../assets/437-tip-compact/menu-zoom-200-dark-360.png) includes a preview-only eye overlay; these are usability limitations, not evidence of an ideal layout. CSS zoom is only a surrogate, not native browser or OS scaling. Container-query support in target WebViews, screen readers, native voice-prompt behavior and other menus remain unverified; this does not complete the audit.

#### Simultaneous tip follow-up

A synthetic coexistence probe exposed another narrow-zoom failure: a forced voice-typing prompt and onboarding tip could squeeze the onboarding card to 4px, making its dismiss control unreachable. The preview probe temporarily replaced the voice-tip side-effect module and injected a prompt into preview state; it did not prove that the real eligibility/typing path produces this state. The right-hand stack now becomes a named, keyboard-scrollable region while a voice prompt is present, without replacing or moving focus from an existing onboarding card. Its label uses a new `Tips` message in all catalogs; non-English translations need human review. The voice card alone uses the same scrollable stack. A left-docked voice card is itself scrollable, retains Escape handling, and ignores focus/scroll within its dock when deciding whether to re-dock.

With that synthetic injection, Chromium at 360 × 380 in both themes and CSS zoom 1 and 2 passed keyboard Home/End, Tab, mouse-wheel scrolling, and hit tests for both dismiss controls; closing the voice card left the onboarding tip present. All ten locales passed a light CSS-zoom-2 stack and onboarding-dismiss hit test with focus retained when the prompt joined. A separate injected bottom-right editor test checked left-dock scrolling, No thanks hit testing, Escape and editor focus return in both themes at CSS zoom 1 and 2. It is not a native typing, eligibility, screen-reader, OS zoom or all-geometry test; at very narrow sizes the left dock can still overlap the editor. Nine focused suites passed 117 tests, desktop TypeScript, targeted oxlint and Fallow new-only passed with inherited warnings; deleting the outer scroll rule failed the coexistence regression. The previous 22/22 Turbo run predates this follow-up.

### Microphone refresh pending focus

An intercepted Chromium preview held microphone enumeration pending and reproduced focus leaving the dialog paper when the focused refresh button became natively disabled. The refresh action now stays focusable with `aria-disabled` and `aria-busy`; a synchronous ref rejects duplicate manual activations, while device-change requests retain their existing latest-generation ownership. Native disabled behavior remains for an externally disabled selector and supplied device lists. The busy button remains pointer hit-testable rather than passing clicks through to whatever is underneath.

The intercepted pending state was checked at 360 × 380 and 800 × 600 in both themes: focus remained on refresh, its center hit-tested to the button, and moving focus to Close was not reversed. An injected enumeration failure followed by keyboard retry was also checked in those four cases. The narrow failure screenshot showed that the bottom of the error message can be clipped in the scrollable content; this remains a usability issue requiring further work, not evidence of complete feedback visibility. Six focused suites passed 48 tests, including same-tick duplicate activation, rejection/retry and out-of-order device-change completion; TypeScript, targeted oxlint and formatting passed. These checks use synthetic preview interception, not real hardware, native WebViews, assistive technology or OS scaling.

A subsequent forced serial Turbo run on staged tree `6b4bc2095402d5153137f325b4171e5ca0d13f33` completed 22/22 tasks uncached; desktop reported 521 files and 6,021 tests passed, with 2 files and 54 tests skipped. The run does not cover the blocked native binding generation. A separate delayed synthetic failure at 360 × 380 in both themes left focus on Close when the user had moved it there before completion.

#### Microphone refresh feedback and short-window follow-up

The clipped narrow error above is improved for an explicit manual refresh: if focus remains on Refresh and the focused action and alert can fit together, the alert is scrolled into view without changing focus. Background device-change errors and a failure after focus moves elsewhere do not trigger that scroll. If the focused action and alert cannot fit together in the viewport or an enclosing scrollport, the code preserves the focused action instead; the alert can still be partially or entirely below the visible area. Focused tests exercise these branches, and removing the short-scrollport check makes its regression fail. A manual refresh failure in intercepted Chromium preview at 360 × 380 and 800 × 600 in both themes retained focus, exposed a hit-testable retry and allowed keyboard retry; the inspected [dark narrow still](../assets/437-microphone-refresh/failure-dark-360.png) shows the complete error. A delayed failure after focus moved to Close did not pull focus back.

The dialog now has a title-labelled, focusable content region. At small effective widths its paper becomes the scrollport and actions stack; short windows use smaller margins and title spacing. In preview Chromium, both themes at 360 × 380 and 800 × 600 with CSS zoom 1 and 2 passed region Home/End, a Close center hit test after scrolling, Escape and focus return. All ten locales passed a light 360 × 380 CSS-zoom-2 region-End/Close hit test and Escape, with zoom applied **after** opening the dialog. The inspected [dark zoom still](../assets/437-microphone-refresh/failure-dark-360-zoom-2.png) shows that the failure remains only partly visible when the focused button and error cannot fit together; the eye control is preview-only. At 360 × 380 with CSS zoom 2 applied **before** opening, the settings navigation rail intercepted the microphone opener in this preview; that separate settings-layout problem remains open. CSS zoom is a surrogate, not native OS scaling, and these checks do not establish native WebView, real device, assistive-technology, all-controls or all-locales failure behavior. This is not a completed overlay audit.

Six focused microphone/dialog suites passed 52 tests before a subsequent refactor and added scrollport regression; four of those suites then passed 40 tests, with TypeScript and targeted oxlint clean. Fallow new-only passed with inherited warnings. The 22/22 Turbo run above predates this follow-up.

The follow-up's staged tree `5e30b31b3b13ebffac82153db875cac19b862be2` subsequently passed a forced serial Turbo run: 22/22 tasks uncached, 521 desktop test files and 6,026 tests passed, with 2 files and 54 tests skipped. This still excludes the blocked native binding generation and is not merge clearance.

#### Microphone save feedback follow-up

The compact save-failure reproduction recorded in the audit queue led to a change in placement: the dialog now renders a single inline save result beside its actions rather than inside the distant preferred-microphone section. The alert/status is keyboard-focusable so a longer message can be read by scrolling without moving focus automatically. When focus is still on Save after a failure, or is restored to Close after success, adjacent feedback is brought into view without scrolling the focused action away. If both cannot fit, the helper reveals as much as it can while keeping the action visible; it does not scroll back to an already clipped action or follow the user after focus has moved. The refresh path uses the same helper. A pending Save remains pointer hit-testable and the existing synchronous guard rejects duplicate activation.

An intercepted Chromium preview forced rejection before invoking the real preference action, or simulated success, at 360 × 380 in both themes with CSS zoom 1 and 2 applied after opening. Save retained focus on failure; Close received focus on success when Save still held it; Tab reached the result and Shift+Tab returned. The [dark zoom-2 error still](../assets/437-microphone-refresh/save-error-dark-360-zoom-2-after.png) was inspected; the eye overlay is preview-only. Separate held-write probes checked duplicate activation, pending Escape, pointer hit testing and moving focus to Record before success or failure in both themes at zoom 1 and 2. The focused Record remained at the same screen position; the browser's paper scroll offset changed on zoom-2 success as content above it changed.

All ten locales were checked in light preview at 360 × 380 and CSS zoom 2 with injected rejection: the beginning of the error became visible and Tab reached it. The German alert was taller than the available paper, so it could not fit all at once; ArrowDown/ArrowUp on the focused alert exposed its bottom and top in a separate probe. These are not real native writes, target-WebView, actual OS scaling or screen-reader tests. A short content area remains a tradeoff when result feedback occupies the footer, and the preview-only eye overlay can cover text. Seven focused suites passed 56 tests plus three hook tests; desktop TypeScript and targeted oxlint passed. A partial-scroll mutation was rejected by its unit regression. These changes postdate the 22/22 Turbo run immediately above and do not resolve broader ambiguous-write reconciliation.

### Clear-dialog native string errors

The Tauri clear command returns `Result<(), String>`, so an IPC failure can
arrive at the renderer as a string rather than an `Error`. A mocked rejection
with actionable text previously rendered only “Failed to clear local data.”
The clear dialog now preserves a nonempty string in the same way it preserves an
`Error.message`, including the existing gate-message localization; an empty or
unknown rejection retains the generic fallback. Focused tests cover a native-like
string rejection and a blank rejection, and verify neither completes the clear or
removes the browser marker. They do not establish the outcome of a rejected IPC,
safe retry, native error provenance, or durable cleanup. No actual clear ran.

The forced serial Turbo log for staged code tree `8d34945d746932c1d81a65f4ff37e796adfae0de` reports 22 of 22 tasks successful and desktop 6,046 tests passed with 54 skipped; the enclosing shell reached its 1,200-second limit as Turbo printed its summary, so a successful process exit was not observed. The subsequent staged changes are this documentation only. Focused clear-dialog tests (20), TypeScript, targeted oxlint, and the Fallow audit completed successfully; Fallow still reported inherited complexity warnings. Native binding generation and packaged runtime remain outside this run.

### Microphone dialog and preview-toolbar stacking spot check

On `/dashboard/settings/dictation?scenario=populated` in the browser preview at 447 × 442 CSS pixels, the Microphone settings paper measured x=12, y=12, width=423, height=418. The inspected light and dark stills are [`light`](../assets/437-microphone-modal/microphone-dialog-light-webkit-narrow.png) and [`dark`](../assets/437-microphone-modal/microphone-dialog-dark-webkit-narrow.png); the footer remained within the viewport. With the preview toolbar shown, computed stacking was toolbar z-index 1298 and dialog paper z-index 1300; a hit-test at the disabled Save action's center resolved to the dialog action wrapper, not to the preview toolbar. This is DOM-level evidence for the preview control not obscuring that sampled dialog, not a successful Save click or a survey of other dialogs. The toolbar is a preview-only control, and the check used Chromium, not the native WebView. The separate `PreviewToolbar.test.tsx` regression test asserts the toolbar's 1298 value.

This 447 × 442 spot check adds no closure to the individual overlay audit. It did not exercise the enabled Save path, native device enumeration, all themes/states/locales, OS scaling or assistive technology; keep the microphone and global overlay rows open unless the applicable per-state evidence is recorded elsewhere.
