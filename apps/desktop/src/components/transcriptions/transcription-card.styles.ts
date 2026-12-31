import type { Theme } from "@mui/material/styles";
import type { SystemStyleObject } from "@mui/system";
import { cssTransition } from "../../styles/motion";
import type { ColorVariable } from "../../styles/palette";
import { inkVar, surfaceAlphaVar } from "../../styles/palette";

const hoverGradient = (surfaceVariable: ColorVariable) =>
  `linear-gradient(180deg, ${surfaceAlphaVar(surfaceVariable, 0)} 0%, ${surfaceAlphaVar(surfaceVariable, 1)} 62%, var(${surfaceVariable}) 100%)`;

const dividerFadeGradient = (solidColor: string, fadeColor: string) =>
  `linear-gradient(90deg, ${fadeColor} 0%, ${solidColor} 22%, ${solidColor} 78%, ${fadeColor} 100%)`;

/**
 * Shared shell for a transcription record card (Recent + History).
 *
 * At rest the row sits flat and unframed on `level0` so the thin `<Divider />`
 * carries separation without boxed outlines. On hover (or while its overflow
 * menu is open) the mockup's vertical fade from canvas into `level1` glides in
 * behind the content. Negative horizontal margins align the text column with
 * the section headings and divider while letting the hover surface breathe on
 * each side. The loading skeleton shares this shell so hydration does not pop.
 */
export const transcriptionCardSx = (
  theme: Theme,
): SystemStyleObject<Theme> => ({
  position: "relative",
  mx: -1.5,
  px: 1.5,
  py: 1,
  borderRadius: `${theme.shape.borderRadius}px`,
  "& > :not([data-details-trigger])": {
    position: "relative",
  },
  "&::before": {
    content: '""',
    position: "absolute",
    inset: 0,
    borderRadius: "inherit",
    pointerEvents: "none",
    opacity: 0,
    transition: cssTransition("opacity"),
    background: hoverGradient("--app-palette-level1"),
  },
  "&:hover::before, &[data-menu-open='true']::before": {
    opacity: 1,
  },
});

/** The transcript clamps to this many lines, and the row reserves all of them. */
export const TRANSCRIPT_CLAMP_LINES = 3;

/** Line height the clamped transcript is set at. */
export const TRANSCRIPT_LINE_HEIGHT = 1.36;

/** Height of one placeholder line, and the gap beneath it. */
export const TRANSCRIPT_SKELETON_BAR_HEIGHT = 15;
export const TRANSCRIPT_SKELETON_BAR_GAP = 6;

/**
 * Height a transcript block reserves whatever its length.
 *
 * The incoming-save placeholder draws the clamp's three lines, so a saved row
 * with one line would be shorter and pull every row below it up at the swap.
 * Every card reserves the placeholder's own height, so the swap replaces bars
 * with text in the same box and the rows below never move.
 */
export const TRANSCRIPT_RESERVED_HEIGHT =
  TRANSCRIPT_CLAMP_LINES * TRANSCRIPT_SKELETON_BAR_HEIGHT +
  (TRANSCRIPT_CLAMP_LINES - 1) * TRANSCRIPT_SKELETON_BAR_GAP;

export const transcriptReserveSx: SystemStyleObject<Theme> = {
  minHeight: TRANSCRIPT_RESERVED_HEIGHT,
};

/** Height of the footer's control lane, which its shortest row still reserves. */
export const TRANSCRIPT_FOOTER_HEIGHT = 24;

/**
 * Native details button stretched over a transcription card's plain surface.
 *
 * Sits inside the card as a sibling of the header, transcript and footer (never
 * around them) so controls never nest inside a `<button>` (WCAG 4.1.2) and their
 * clicks or keys never bubble through it. Header time and footer date wrappers
 * keep `z-index: auto` below this button's `zIndex: 2` so their area opens
 * details; the transcript text, compact player pill, options pill and Show more
 * toggle rise to `zIndex: 3`. The transcript sits above so pointer drags stay
 * selectable and forward only plain clicks here. Because the button is inside
 * the card, hovering or clicking it still keeps the card's `:hover` gradient
 * active, and `:active` paints the theme's own selected wash as press feedback
 * without transforming the full-card surface.
 */
export const transcriptionDetailsTriggerSx = (
  theme: Theme,
): SystemStyleObject<Theme> => ({
  position: "absolute",
  inset: 0,
  zIndex: 2,
  m: 0,
  p: 0,
  border: 0,
  borderRadius: "inherit",
  appearance: "none",
  backgroundColor: "transparent",
  cursor: "pointer",
  WebkitTapHighlightColor: "transparent",
  "&:focus-visible": {
    outline: "2px solid",
    outlineColor: theme.vars?.palette.chrome,
    outlineOffset: "2px",
  },
  "&:active": {
    backgroundColor: "action.selected",
  },
});

/**
 * The transcript text click layer that sits above the press-receiving trigger.
 *
 * It owns pointer-down over the paragraph so selection drags stay native,
 * which means the trigger below never sees those presses — so this layer
 * carries the same `:active` selected wash itself and press feedback stays
 * uniform across the whole card surface.
 */
export const transcriptClickLayerSx: SystemStyleObject<Theme> = {
  position: "relative",
  zIndex: 3,
  cursor: "pointer",
  "&:active": {
    backgroundColor: "action.selected",
  },
};

/**
 * Narrow, edge-faded hairline separator between transcription cards.
 *
 * Clears MUI's default bottom border and paints a 1px horizontal gradient so
 * the divider stays centered beneath the card without running full-bleed
 * across the reading column.
 */
export const transcriptionDividerSx = (): SystemStyleObject<Theme> => ({
  "&.MuiDivider-root": {
    margin: "4px auto",
    width: "64%",
    height: "1px",
    borderWidth: 0,
    borderBottomWidth: 0,
    background: dividerFadeGradient(inkVar(0.1), inkVar(0)),
  },
});
