# Settings row glyphs centre on the full row, not the title's first line

Date: 2026-12-21
Status: accepted

## Context

Every settings row leads with a glyph in a 22px lane, and `SettingRow` and
`SettingToggleRow` had one rule for a described row: `alignSelf: flex-start`
pinned the glyph to the title's first line. A single-line row kept the slot
centred. The intent was that a glyph names the title, so it should sit on the
title's line rather than between the title and its description.

That rule put the mark at the top of the row on every page where a label
carries a description, which is most of them. The gap is most visible on the AI
models page, where a provider logo or fallback glyph sits high beside a title
and a two-line description, and on the Fast styling toggle row. Two rows in one
group also disagree about where their glyphs sit, because one label wraps and
the next does not.

## Decision

Centre every glyph against the full row height. `leadingSlotSx` no longer takes
a `hasDescription` branch, and both `SettingRow` and `SettingToggleRow` pass it
directly. The row already sets `alignItems: center`, so the slot only has to
stop overriding `alignSelf`.

The rejected alternative was to keep first-line alignment and instead pad the
slot per row. That makes the glyph position depend on each row's label length,
which is exactly the neighbour-dependent layout the lane exists to avoid.

## Consequences

A described row and a single-line row put their glyphs on the same vertical
axis, so a group reads as one column of marks. The glyph no longer anchors to
the title's first line, so a tall row with a long description carries its mark
at the row's middle rather than at its head.

The lane rules are unchanged: the width still has a floor of the glyph size,
`flexShrink` stays off, and a wider identity mark such as the avatar or a
provider logo still widens its own lane. The mark stays `aria-hidden`, so the
accessible name is still the title.
