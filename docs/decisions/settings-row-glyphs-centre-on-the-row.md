# Settings row glyphs centre on the label block, not the title's first line

Date: 2026-12-21
Status: accepted

## Context

Every settings row leads with a glyph in a lane with a 24px floor, and
`SettingRow` and `SettingToggleRow` had one rule for a described row:
`alignSelf: flex-start` pinned the glyph to the title's first line. A
single-line row kept the slot centred. The intent was that a glyph names the
title, so it should sit on the title's line rather than between the title and
its description.

That rule put the mark at the top of the row on every page where a label
carries a description, which is most of them. The gap is most visible on the AI
models page, where a provider logo or fallback glyph sits high beside a title
and a two-line description, and on the Fast styling toggle row. Two rows in one
group also disagree about where their glyphs sit, because one label wraps and
the next does not.

Issue #510 asks for the opposite rule: centre every settings row's glyph
against the full row height, described rows and single-line rows alike, and
remove the first-line assertion from the design docs. It names the AI models
page and the Fast styling toggle row, and it asks for long descriptions and
narrow windows to keep the same alignment. The visual-verification record for
issue #369 had recommended pinning every mark to its title's first line to
bring a 364px panel row's mark near its title. #510 supersedes that
recommendation: the tall `voquill_migration` panel row now carries its mark at
the panel's middle, which is what centring on the label block means.

## Decision

Centre every glyph on its label block, which is the full row height unless a
wide control wraps beneath the label. `leadingSlotSx` no longer takes a
`hasDescription` branch, and both `SettingRow` and `SettingToggleRow` pass
`leadingSlotSxFor(iconTone)`, which returns that lane and adds the danger tint
when the row asks for it. The row already sets `alignItems: center`, so the slot
only has to stop overriding `alignSelf`. A wrapped control stays on its own flex
line, so the glyph keeps its place beside the text.

The rejected alternative was to keep first-line alignment and instead pad the
slot per row. That makes the glyph position depend on each row's label length,
which is exactly the neighbour-dependent layout the lane exists to avoid.

## Consequences

A described row and a single-line row put their glyphs on the same vertical
axis, so a group reads as one column of marks. The glyph no longer anchors to
the title's first line, so a tall row with a long description carries its mark
at the label block's middle rather than at its head. When a narrow card wraps a
wide control below the label, the glyph travels with the text on the first flex
line instead of dropping between the two lines.

The lane rules are unchanged: the width has a 24px floor, `flexShrink` stays
off, and the one wider identity mark, the 48px avatar, widens its own lane.
Provider logos render at the 22px glyph size, so they sit inside the floor
rather than widening it. The lane floor and the row's inner gap are exported
from the row chassis, and the row container, the label block and the
voice-activation note all read that one gap, so the note's caption and every
title stay on one column when the spacing changes. The mark stays `aria-hidden`, so the accessible name
is still the title.
