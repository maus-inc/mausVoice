# A settings group inside a floating surface is an outline, not a plate

Date: 2026-12-03
Status: accepted

## Context

The local style panel lives only inside the AI post processing dialog. It drew
its groups with `settingsCardSx`, the page's resting surface: a paper face, a
hairline, and `premiumSurface.rest` on top. The dialog paper already carries
`premiumSurface.hover`, its own hairline and the scrim behind it, so every group
repeated the inset rim and the cast inside a surface that already had both.

The owner reviewed the captured frames and named the result: each row reads as a
3D keycap on a keycap, which is out of place in a pop-up. The row surface is
right on a settings page, where cards sit on the level0 canvas and the lift
separates them from a flat background. It is wrong one layer down, where nothing
is flat to separate from.

## Decision

A settings group draws one of two surfaces.

- `raised`, the default, is `settingsCardSx`: the page's resting surface.
- `flat` is `settingsCardFlatSx`: the container's own paper face, the same 1px
  divider hairline and row dividers, and no rim and no cast.

`SettingGroup` and the new `SettingCard` take `surface`, and every group inside
the post processing dialog passes `surface="flat"`. `DESIGN.md` records the rule
in the surface ladder so a later page-in-a-modal does not reintroduce the lift.

The same review found three more detail defects in the panel, fixed with it:
the mode switcher was left-aligned where the transcription and agent dialogs
centre theirs; a two-line row centred its glyph between title and description
instead of on the title line; and the section tabs moved sideways when a section
gained its customized dot.

## Evidence

- `docs/visual-verification/issue-373/panel-tabs-corrections-dark.png` at
  `85f727ad`: four nested cards each drawing an inset rim under a dialog that
  already has one.
- `docs/visual-verification/issue-373/writing-tab-light.png` at `b07382d1`
  showed the cast as a grey halo on the dialog's paper, the clearest form of
  the defect.
- `AITranscriptionConfiguration.tsx:815` and `AIAgentModeConfiguration.tsx:108`
  already pass `align="center"` to the same `SegmentedControl`.
- Motif's settings dialog and the Salt preferences-dialog pattern both build a
  modal from sections and rows on the dialog's own surface, with the nesting
  kept to two levels.

## Consequences

- A group inside a dialog no longer changes its background against the paper;
  it is read from the hairline and from row hover, the same way the in-flow tip
  card separates from its page.
- The destructive tint still applies on both surfaces.
- The raised surface is unchanged, so every settings page keeps the treatment
  `DESIGN.md` records.
