/**
 * The window's stacking ladder.
 *
 * Every layer that has to sit above another names itself here instead of
 * carrying a literal, so the order is reviewable in one place and a new
 * floating surface picks a rung rather than inventing `9999`.
 *
 * The ladder exists because the title bar is window chrome, not page content.
 * Dialogs are modal to the content below the bar, so they paint under it;
 * menus, selects and popovers open from the bar's own controls, so they paint
 * over it. Anything that must never be clipped by the bar takes a rung above
 * `titleBar`.
 *
 * These values are mirrored into the MUI theme's `zIndex` in `theme.ts`, which
 * is where components that read the theme find them.
 */
export const LAYERS = {
  /** Onboarding tips, under the toasts and every overlay. */
  tipToaster: 1100,
  /** MUI's own default for Dialog, Menu and Popover roots. Dialogs stay here. */
  modal: 1300,
  /** Dialogs that must sit above other dialogs, and still under the chrome. */
  dialogRaised: 1305,
  /** The window's title bar. Above every dialog, below every transient surface. */
  titleBar: 1310,
  /** Menus, selects and autocompletes, which may open over the title bar. */
  popover: 1320,
  /** Frameless resize grips: pure hit targets, above every painted surface. */
  windowChrome: 2000,
  /** Confetti and other full-window celebrations, above everything else. */
  celebration: 2100,
} as const;
