import type { SxProps, Theme } from "@mui/material/styles";

/**
 * The floating tip stack publishes the distance from the window bottom to its
 * own top edge under this property, and a scrolling pane pads its end by that
 * amount. A tip floats over the page by design, so the reservation is what
 * stops the last rows of a page that fits from sitting under the card with no
 * way to scroll them clear.
 */
export const TIP_STACK_INSET_VAR = "--tip-stack-inset";

/**
 * A route whose bottom edge holds a fixed bar, such as the chat composer,
 * cannot pad its end to clear the stack: the bar is not scroll content.
 * Instead the bar publishes its own height here and the stack lifts above it,
 * so the bar keeps every control and the card keeps its corner column.
 */
export const TIP_STACK_LIFT_VAR = "--tip-stack-lift";

export const TIP_STACK_INSET_GAP = 8;

export const tipStackInset = `var(${TIP_STACK_INSET_VAR}, 0px)`;

export const tipStackLift = `var(${TIP_STACK_LIFT_VAR}, 0px)`;

/**
 * The end padding a scrolling pane reserves for the floating stack. `floorPx`
 * keeps the pane's own bottom padding when no tip is visible, because the
 * variable falls back to zero and would otherwise erase it.
 */
export const tipStackInsetPadding = (floorPx = 0): SxProps<Theme> => ({
  paddingBottom:
    floorPx > 0 ? `max(${floorPx}px, ${tipStackInset})` : tipStackInset,
});
