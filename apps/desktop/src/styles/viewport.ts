import type { SxProps, Theme } from "@mui/material/styles";

import { FOCUS_OUTLINE_WIDTH } from "./a11y";

/**
 * Viewport thresholds for the compact dialog shell.
 *
 * A settings dialog that fills the window below these sizes keeps its header,
 * body and actions reachable on a small window. The numbers were repeated as
 * string literals in every dialog, so a change to one left the rest behind.
 */
const COMPACT_DIALOG_WIDTH_PX = 480;
const COMPACT_DIALOG_HEIGHT_PX = 500;
const COMPACT_DIALOG_TIGHT_HEIGHT_PX = 240;
const COMPACT_DIALOG_SHORT_HEIGHT_PX = 420;
const COMPACT_DIALOG_CONTAINER_PX = 220;

/** Below the compact width, whatever the height. */
export const compactDialogWidthQuery = `@media (max-width: ${COMPACT_DIALOG_WIDTH_PX}px)`;

/** Below the compact width and the compact height together. */
export const compactDialogQuery = `@media (max-width: ${COMPACT_DIALOG_WIDTH_PX}px) and (max-height: ${COMPACT_DIALOG_HEIGHT_PX}px)`;

/** Below the compact width and the tight height, where the body folds hardest. */
export const compactDialogTightQuery = `@media (max-width: ${COMPACT_DIALOG_WIDTH_PX}px) and (max-height: ${COMPACT_DIALOG_TIGHT_HEIGHT_PX}px)`;

/**
 * A container query for a paper narrower than `px`. The dialogs measure their
 * own width with this rather than the window's, because a dialog can be narrow
 * inside a wide window once the OS scales the app or the user shrinks it.
 */
export const containerQuery = (px: number) => `@container (max-width: ${px}px)`;

/**
 * A popover paper with less than 320px in either direction. MUI positions a
 * popover in viewport coordinates, so in a very small or heavily zoomed window
 * it can land outside the app; both menus that hit this pin themselves inside
 * the window instead.
 */
export const crampedPopoverContainerQuery =
  "@container (max-width:320px) or (max-height:320px)";

/** Paper narrower than this, measured on the dialog itself rather than the window. */
export const compactDialogContainerQuery = containerQuery(
  COMPACT_DIALOG_CONTAINER_PX,
);

/** Narrow window, or a short one, which both crowd the dialog header. */
export const compactDialogOrShortQuery = `@media (max-width: ${COMPACT_DIALOG_WIDTH_PX}px), (max-height: ${COMPACT_DIALOG_SHORT_HEIGHT_PX}px)`;

/** A dialog body that can take focus so a keyboard scrolls it: the shared
 * short-height padding and the frame focus ring, in one place so a body that
 * opts into focus does not repeat either rule. */
export const focusableDialogContentSx: SxProps<Theme> = {
  minHeight: 0,
  [`@media (max-height: ${COMPACT_DIALOG_SHORT_HEIGHT_PX}px)`]: { pb: 1.5 },
  "&:focus-visible": {
    outline: `${FOCUS_OUTLINE_WIDTH} solid`,
    outlineColor: "primary.main",
    outlineOffset: -2,
  },
};

/**
 * Paper slot overrides shared by the settings dialogs that fill the window on a
 * small viewport. A dialog adds only the rules that differ for its own body.
 */
const compactDialogPaperFrame = (
  tightExtras: Record<string, SxProps<Theme>> = {},
) => ({
  [compactDialogQuery]: {
    m: 1.5,
    width: "calc(100% - 24px)",
    maxHeight: "calc(100% - 24px)",
  },
  [compactDialogTightQuery]: {
    m: 0,
    width: "100%",
    maxWidth: "100%",
    maxHeight: "100%",
    borderRadius: 0,
    "& .MuiDialogTitle-root": {
      px: 1.5,
      py: 0.5,
      fontSize: (theme: Theme) => theme.typography.titleSmall?.fontSize ?? 15,
      lineHeight: (theme: Theme) =>
        theme.typography.titleSmall?.lineHeight ?? 1.35,
    },
    "& .MuiDialogContent-root": { px: 1, py: 0.75 },
    "& .MuiDialogActions-root": { px: 1, py: 0.5 },
    "& .MuiDialogActions-root .MuiButton-root": { minHeight: 36, py: 0.5 },
    ...tightExtras,
  },
});

/**
 * The full paper slot value for a compact settings dialog. The container rules
 * are the ones every dialog in this family shares; a dialog adds only its own.
 */
export const compactDialogPaperSx = ({
  container = {},
  tight = {},
}: {
  container?: Record<string, SxProps<Theme>>;
  tight?: Record<string, SxProps<Theme>>;
} = {}) => ({
  containerType: "inline-size",
  [compactDialogContainerQuery]: {
    "& .MuiDialogContent-root": { px: 1 },
    ...container,
  },
  ...compactDialogPaperFrame(tight),
});
