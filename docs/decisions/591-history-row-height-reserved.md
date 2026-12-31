# Every History card reserves its transcript block, so the pending swap cannot move the list

Date: 2026-12-30
Status: accepted

## Context

The incoming-save placeholder for issue 591 draws three skeleton lines, and a
saved row drew only the lines its transcript needed. Measured in the packaged
window, a one-line row was 94px and a three-line row was 138px, so a short
transcript pulled every row below it up at the moment the placeholder became a
saved row. A list that reflows on the swap is worse than a list with slack,
because the person is reading it while the swap happens.

## Decision

`apps/desktop/src/components/transcriptions/transcription-card.styles.ts` owns
`TRANSCRIPT_CLAMP_LINES`, `TRANSCRIPT_LINE_HEIGHT`,
`TRANSCRIPT_SKELETON_BAR_HEIGHT`, `TRANSCRIPT_SKELETON_BAR_GAP`,
`TRANSCRIPT_RESERVED_HEIGHT` and `TRANSCRIPT_FOOTER_HEIGHT`. The saved card and
the skeleton both draw from those constants, so a card reserves three transcript
lines and its footer control lane whatever its content.

Rejected: sizing the placeholder from the incoming text. The text is not known
until the row exists, so the placeholder would either guess or animate its
height, and both put motion in the list at the moment the person is watching it.

Rejected: reserving only the transcript block and letting the footer collapse.
A row without a date or a `Show more` control was still shorter than the
placeholder, which reserves the lane.

## Consequences

Every History row measures 140px in both themes, verified with
`getBoundingClientRect()` on the packaged window for one-line, three-line and
skeleton rows, so the swap replaces bars with text in the same box.

A one-line transcript now leaves two lines of empty space inside its card. That
is the accepted cost, and it matches how the initial-load skeleton already
reserved the card.

Raising the clamp above three lines means changing `TRANSCRIPT_CLAMP_LINES`,
which moves the skeleton and every card together. A card that sets its own
transcript height would break the invariant, so the reserved-height test in
`apps/desktop/src/components/transcriptions/TranscriptRow.test.ts` renders a
saved row and a skeleton row and fails when either stops reserving its block.
