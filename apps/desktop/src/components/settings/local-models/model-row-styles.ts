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
const MARK_TRACK_WIDTH = ROW_MARK_SIZE + 6;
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
const COMPARISON_COLUMN_WIDTH = SCALE_COLUMN_WIDTH * 2 + SCALE_GAP;

export const SIZE_SLOT_WIDTH = 85;
export const STATE_SLOT_WIDTH = 140;
export const CONTROLS_GAP = 9;
/** A pill's floor, and the width a row reserves while it has no action. */
export const ACTION_PILL_MIN_WIDTH = 75;
export const ACTION_SLOT_WIDTH = ACTION_PILL_MIN_WIDTH;
/** The widest state the slot allows, its gap and the action, so one right edge runs down the list. */
const CONTROLS_COLUMN_WIDTH =
  STATE_SLOT_WIDTH + CONTROLS_GAP + ACTION_SLOT_WIDTH;
/**
 * A fixed track, not `minmax(…, auto)`. The legend and every row are separate
 * grids, so an `auto` track resolves to each one's own content and a longer
 * state word pushes that row's action and the comparison columns out of line
 * with its neighbours. A fixed width keeps one right edge, and the state slot
 * holds its floor and its cap inside it.
 */
const CONTROLS_COLUMN_TRACK = `${CONTROLS_COLUMN_WIDTH}px`;

/**
 * The catalogue column owns the one inline-size container every row and the
 * legend query. A container per row and a second one on the legend measured
 * separate boxes, so a scrollbar between them drew the legend words over rows
 * that had already dropped their bars.
 */
export const catalogueColumnSx = { containerType: "inline-size" } as const;

/** The rows and the legend collapse the comparison columns below this width. */
export const COMPARISON_BREAKPOINT = "@container (min-width: 660px)";
/**
 * The same boundary from the other side, where the name has no comparison
 * columns to share the width with and wraps instead of eliding. `659.98` closes
 * the rounding gap between the two queries.
 */
export const COMPARISON_HIDDEN = "@container (max-width: 659.98px)";

/**
 * The grid a row draws, and the one the header draws above it.
 *
 * The comparison track is a separate template rather than a reserved column,
 * because a track reserved under the breakpoint still bounded the name at zero
 * and left a narrow row with a mark, a size and an action and no model name.
 */
const NARROW_GRID = `${MARK_TRACK_WIDTH}px minmax(0, 1fr) ${CONTROLS_COLUMN_TRACK}`;
const WIDE_GRID = `${MARK_TRACK_WIDTH}px minmax(0, 1fr) ${COMPARISON_COLUMN_WIDTH}px ${CONTROLS_COLUMN_TRACK}`;

export const catalogueGridTemplate = (withComparison: boolean): string =>
  withComparison ? WIDE_GRID : NARROW_GRID;

/**
 * The row's grid across widths: narrow by default, wide only while the
 * container can draw the bars and their labels.
 */
export const rowGridSx = (compact: boolean) => ({
  gridTemplateColumns: catalogueGridTemplate(false),
  ...(compact
    ? null
    : {
        [COMPARISON_BREAKPOINT]: {
          gridTemplateColumns: catalogueGridTemplate(true),
        },
      }),
});

/**
 * The legend's own line. It shares the row grid, so a bar sits under its own
 * word down the whole catalogue, and it disappears with the bars it names.
 */
export const legendGridSx = {
  display: "none",
  [COMPARISON_BREAKPOINT]: { display: "grid" },
  gridTemplateColumns: catalogueGridTemplate(true),
  columnGap: ROW_COLUMN_GAP,
  alignItems: "center",
  pl: ROW_PADDING_LEFT,
  pr: ROW_PADDING_RIGHT,
};

/** The keyboard ring for a catalogue row's controls. */
export const rowFocusRingSx = {
  "&:focus-visible": {
    outline: "2px solid",
    outlineColor: "var(--app-focus-ring)",
    outlineOffset: 2,
  },
} as const;
