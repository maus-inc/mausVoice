/**
 * The window's stacking ladder.
 *
 * Every layer that has to sit above another names itself here instead of
 * carrying a literal, so the order is reviewable in one place and a new
 * floating surface picks a rung rather than inventing `9999`.
 *
 * The title bar is not on the ladder. It keeps its own low layer, and the
 * dialog surface is inset below it instead, so a popup opened from the bar
 * still paints over the bar the way it always has. Raising the bar would make
 * every menu, select and context menu that sits between the bar and the modal
 * layer render underneath it, which reads as a clipped or shifted popup.
 *
 * These values are mirrored into the MUI theme's `zIndex` in `theme.ts`, which
 * is where components that read the theme find them.
 */
export const LAYERS = {
  /** Onboarding tips, under the toasts and every overlay. */
  tipToaster: 1100,
  /** MUI's own default for Dialog, Menu and Popover roots. Dialogs stay here. */
  modal: 1300,
  /** Dialogs that must sit above other dialogs. */
  dialogRaised: 1305,
  /** Menus, selects and autocompletes, which may open over the title bar. */
  popover: 1320,
  /** Frameless resize grips: pure hit targets, above every painted surface. */
  windowChrome: 2000,
  /** Confetti and other full-window celebrations, above everything else. */
  celebration: 2100,
} as const;
