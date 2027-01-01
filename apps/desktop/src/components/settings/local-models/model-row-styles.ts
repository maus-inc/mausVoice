/**
 * The geometry shared by a catalogue row and the column header above it.
 *
 * Both draw the same grid, so a width that lives here cannot drift between
 * them. The mark track, the gaps and the row paddings are the board's own,
 * measured on its 713 px row with a 28 x 28 mark inset 15 and a name at 58. The
 * comparative columns are the exception: the board repeats its two labels in
 * every row, and they sit once in the header here, so those two columns are
 * sized to the labels instead of to the bars between them.
 */

export const ROW_MARK_SIZE = 28;
/**
 * The board leaves 15 px between the mark and the name, 6 more than the grid
 * gap, so the mark's track carries the difference.
 */
export const MARK_TRACK_WIDTH = ROW_MARK_SIZE + 6;
export const ROW_COLUMN_GAP = "9px";
export const ROW_PADDING_LEFT = "14px";
export const ROW_PADDING_RIGHT = "15px";

/**
 * The two comparative columns. The label is drawn once in the header, so the
 * column is wide enough for the longest shipped label rather than for the bar,
 * and the 36 px bar is centred under its own word. A translation that outgrows
 * the slot wraps in the header, where it costs one line, never in a row.
 */
export const SCALE_COLUMN_WIDTH = 96;
export const SCALE_GAP = 12;
export const COMPARISON_COLUMN_WIDTH = SCALE_COLUMN_WIDTH * 2 + SCALE_GAP;

export const SIZE_SLOT_WIDTH = 85;
export const STATE_SLOT_WIDTH = 140;
export const CONTROLS_GAP = 9;
/** A pill's floor, and the width a row reserves while it has no action. */
export const ACTION_PILL_MIN_WIDTH = 75;
export const ACTION_SLOT_WIDTH = ACTION_PILL_MIN_WIDTH;
/** The state or size slot, its gap and the action, so one right edge runs down the list. */
export const CONTROLS_COLUMN_WIDTH =
  SIZE_SLOT_WIDTH + CONTROLS_GAP + ACTION_SLOT_WIDTH;
/** The same column with room to spare, so a longer state word is not cut. */
export const CONTROLS_COLUMN_TRACK = `minmax(${CONTROLS_COLUMN_WIDTH}px, auto)`;

/** The row and the header collapse the comparison columns below this width. */
export const COMPARISON_BREAKPOINT = "@container (min-width: 660px)";

/** The grid a row draws, and the one the header draws above it. */
export const catalogueGridTemplate = (compact: boolean) =>
  compact
    ? `${MARK_TRACK_WIDTH}px minmax(0, 1fr) ${CONTROLS_COLUMN_TRACK}`
    : `${MARK_TRACK_WIDTH}px minmax(0, 1fr) ${COMPARISON_COLUMN_WIDTH}px ${CONTROLS_COLUMN_TRACK}`;

/** The keyboard ring for a catalogue row's controls. */
export const rowFocusRingSx = {
  "&:focus-visible": {
    outline: "2px solid",
    outlineColor: "var(--app-focus-ring)",
    outlineOffset: 2,
  },
} as const;
