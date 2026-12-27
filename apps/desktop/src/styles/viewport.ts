/**
 * Viewport thresholds for the compact dialog shell.
 *
 * A settings dialog that fills the window below these sizes keeps its header,
 * body and actions reachable on a small window. The numbers were repeated as
 * string literals in every dialog, so a change to one left the rest behind.
 */
export const COMPACT_DIALOG_WIDTH_PX = 480;
export const COMPACT_DIALOG_HEIGHT_PX = 500;
export const COMPACT_DIALOG_TIGHT_HEIGHT_PX = 240;
export const COMPACT_DIALOG_SHORT_HEIGHT_PX = 420;

/** Below the compact width, whatever the height. */
export const compactDialogWidthQuery = `@media (max-width: ${COMPACT_DIALOG_WIDTH_PX}px)`;

/** Below the compact width and the compact height together. */
export const compactDialogQuery = `@media (max-width: ${COMPACT_DIALOG_WIDTH_PX}px) and (max-height: ${COMPACT_DIALOG_HEIGHT_PX}px)`;

/** Below the compact width and the tight height, where the body folds hardest. */
export const compactDialogTightQuery = `@media (max-width: ${COMPACT_DIALOG_WIDTH_PX}px) and (max-height: ${COMPACT_DIALOG_TIGHT_HEIGHT_PX}px)`;

/** Narrow window, or a short one, which both crowd the dialog header. */
export const compactDialogOrShortQuery = `@media (max-width: ${COMPACT_DIALOG_WIDTH_PX}px), (max-height: ${COMPACT_DIALOG_SHORT_HEIGHT_PX}px)`;
