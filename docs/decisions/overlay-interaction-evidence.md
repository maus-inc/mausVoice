# Overlay interaction evidence

This record separates observed states from source inspection. It is not a claim
that the full issue #437 interaction audit is complete.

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
| AI transcription | 600 × 663 | Named, Escape and focus return observed; visual view partly obscured by preview error |
| AI post processing | 600 × 339 | Named, Escape and focus return observed |
| Assistant mode | 600 × 663 | Named, Escape and focus return observed |
| Style hotkeys | 600 × 663 | Named, Escape and focus return observed |
| Clear local data | 600 × 459 | Named, Escape and focus return observed; destructive action not executed |
| Delete account | 600 × 382 | Named, Escape and focus return observed; destructive action not executed |
| Diagnostics | 444 × 428 | Named, Escape and focus return observed |
| Multi-device | 600 × 663 | Named, Escape and focus return observed |

The first attempt to find app keybindings, shortcuts, profile and change-password
triggers by their presumed labels did not find them. It does not count as an
inspection of those dialogs. Other overlays and non-default states also remain
unverified; the source inventory is in `overlay-naming-and-icons.md`.

## Focusable checklist guidance

The getting-started information icons were source-inspected and found to be
non-focusable. They now expose their localized guidance as their accessible name,
receive keyboard focus, and show a focus ring. In the populated desktop preview,
programmatic focus opened the tooltip and produced a 2px focus outline. The
regression test checks focusability, name and tooltip text; it does not test a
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
`menu-current-light.png` shows the current open dictation-language menu.

## Model picker component harness

A temporary Chromium harness rendered the actual `FreeSoloModelAutocomplete`
with the production theme and three fixture models. The popup paper measured
14px in both schemes; ArrowDown and Enter selected the first model. This isolates
the shared component and does not exercise network-backed provider state or
its surrounding dialog.
