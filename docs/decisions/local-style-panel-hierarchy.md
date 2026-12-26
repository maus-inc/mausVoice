# The local style panel: one style object, its knobs, then the result

**Date:** 2026-12-15
**Status:** Accepted
**Surface:** the Local style panel inside the AI post processing dialog
(`apps/desktop/src/components/settings/LocalStyleProfilesSettings.tsx`), its section tab
strip, its row cards, and the profile controls beside them.
**Branch:** `feat/local-offline-style-engine`, PR #425.

## Context

One sentence: choose which style is being tuned and see what it does to a sample
sentence while you change it.

Everything on the panel serves that sentence. A control that does not change the result,
or a piece of chrome that does not help pick the style, is not part of it.

## Decision

### Reading order

The eye should hit, in order:

1. **The style object.** The panel heading "Local styles", the style picker, and the quiet
   "New profile" action. One heading, one object, one secondary action.
2. **The sections.** Corrections, Grammar, Writing as a tab strip, each with one line that
   says what it governs.
3. **The knobs.** The rows for the open section.
4. **The result.** The preview card, pinned at the right when the panel is wide, and below
   the knobs when it is narrow.
5. **The promise.** "Styling stays on this device", read last, at the foot of the knobs.

Why that order. The panel is a tuning surface: a person arrives knowing they want to change
something, so the object and its knobs come before the evidence that the change worked. The
preview is the payoff, not the entry point, and the privacy note is reassurance that belongs
after the work, not a card competing with the result.

The order before this record was: preview first, promise second, object and knobs after.
Measured at an 820px window, that put the first control 525px below the top of the dialog
body, so nothing on the panel could be changed without scrolling past a result for a style
the reader had not chosen yet.

### Grid, spacing, type

- **Grid.** One column below 820px of the panel's own width. At 820px and above,
  `minmax(0, 1fr) 300px` with a 24px gap, the preview in the second track. The 300px track
  is unchanged and keeps the sample and the result at one measure.
- **Pin.** None. The preview column was made `position: sticky` once before and the page's
  sticky caption band covered it as soon as the page scrolled, so the panel keeps a test
  that fails on `position: sticky` ("scrolls the preview with the page instead of under the
  caption band"). That band is above the dialog too, so the same top edge would hide the
  preview in the dialog. The column scrolls with its rows, and the empty paper under it at
  1440 is the cost of a 300px rail, accepted rather than paid for with a covered preview.
- **Spacing.** 24px between the two tracks and between cards, 16px between the cards in a
  track, 4px rhythm inside rows. Every value is a theme step (`gap: 3`, `spacing={2}`), no
  literal.
- **Type roles.** Dialog title (existing), panel heading `h6` (existing, the only 20px
  heading in the panel), row title 15px/600 (existing `SettingRow`), row description and
  captions 13.5px `text.secondary` (existing `body2`), preview body 15px (existing). The
  preview card carries no title, so no second 20px heading sits on the panel heading's line.
- **Tokens only.** No colour, radius, duration or font size is written at this call site.
  Surfaces come from `SettingGroup`/`SettingCard`, focus rings from the theme, and the one
  new visual property (sticky) is layout, not paint.

### Controls, rows, containers

| Thing | Primitive |
| --- | --- |
| Panel section | `SettingGroup` with `surface="flat"` inside the dialog |
| A knob | `SettingRow` with `SettingSelect` or a switch |
| The style picker | `SettingSelect` inside a `SettingRow` |
| The section switch | MUI `Tabs` with the panel's `tabsSx`, ids per instance via `useId` |
| "New profile", "Reset section", "Restore sample" | MUI `Button`, text variant |
| "Delete profile" | MUI `Button`, `color="error"`, guarded by `ConfirmDialog` |
| The promise | `SettingsNoticeCard` |
| The preview | `SettingGroup` with no title, sample field plus result block |

No new primitive was needed. The one change to a shared component's usage is the preview
group dropping its title and description, which is the group's own prop, not a restyle.

### States, as words and as layout

- **Empty.** No custom profiles. The picker shows the selected built-in, "New profile" is
  enabled, the tabs show no dot, and no "Reset section" button is present. There is no
  empty-list state because the built-in styles always exist.
- **Loading.** None, by decision. A write is a local store write and the UI is optimistic.
  A spinner on a 5ms write would flicker. The preview updating is the feedback.
- **Error.** A failed write shows a toast: "Could not save this style. Your change was not
  kept." The optimistic value reverts because the store, not the component, holds the
  truth. Before this record the failure was logged and nothing on screen said so.
- **Disabled.** "New profile" is disabled at the profile limit (3 custom profiles), with
  its reason in the tooltip that already exists.
- **Read only.** Not a state this panel has. Nothing on the surface renders read only.
- **Success.** No toast per keystroke. Creating a profile selects it, and the preview
  changes as the style changes.

### References

- **mausVoice Settings, Dictation** (`/dashboard/settings/dictation`, captured 2026-12-15).
  Took the house density: section heading on page paper, one card, rows with a 22px glyph
  lane, a 72ch description measure, controls right. Rejected its use of three-line
  descriptions where a two-line one would do; the local panel's rows stay to two.
- **mausVoice Settings, Appearance** (`/dashboard/settings/appearance`, captured
  2026-12-15). Took the segmented control and the row rhythm for the mode switch and the rows.
  Rejected the three-line explanation under "Pill loading indicator"; that length is
  earned by four modes, and nothing in this panel has four.
- **The AI and models page** (`/dashboard/settings/ai-models`, captured 2026-12-15). Took
  the section heading plus card pattern the panel sits inside, so the panel does not
  invent a second container style inside the dialog. Rejected its habit of giving every
  card a heading: inside a dialog, a card title that matches the panel heading's size is
  what made this surface read as two forms side by side.

The committed design wins over all three where they disagree. `DESIGN.md` asks for one
focal object and borders over shadows; the preview card keeps the flat face the dialog
already draws (`settingsCardFlatSx` behaviour through `SettingGroup surface="flat"`).

## Consequences

1. The preview card drops its title and caption. The sample field and the "Result" label
   name it. This leaves one 20px heading in the panel.
2. The DOM order is controls then preview, with the grid placing the preview in the second
   track. Stacked, the first control now sits within the first screen.
3. "New profile" becomes a text button with a plus glyph, so it stops competing with the
   panel heading.
4. The sample field starts at two rows instead of three. A three-line sample still grows
   the field; a one-line sample no longer leaves an empty row in a full-width column.
5. A failed save shows a toast.
6. Two copy trims: the promise loses its second sentence about a different mode, and the
   filler-word row loses an orphaned word on a third line.

### What the decision does not change

- The 300px preview track. A full-width preview band would read better at 1440, but it
  moves the result away from the row being changed, and the pinned track is the committed
  layout. This is the call to revisit if the panel ever grows a third column.
- The mode switch (API / Local / Off) stays centered in the dialog. It belongs to the
  dialog, not to this panel.
- The section caption line stays above its card. It is the house pattern for a group
  description on every settings page.
