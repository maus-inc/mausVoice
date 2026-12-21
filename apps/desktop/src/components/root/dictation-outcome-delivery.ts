import type { DictationPillVisibility } from "@maus-inc/types";
import type { PillOutcome } from "../../utils/overlay.utils";

/** The surface a terminal dictation outcome can reach. */
export type OutcomeSurface = "pill" | "snackbar";

/**
 * Where a terminal outcome has to go.
 *
 * A hidden pill keeps itself unmapped for a banner without a button
 * (`should_show_pill` returns `owns_surface`, which a buttonless banner never
 * sets), so an outcome sent to it is never drawn. The snackbar is the surface
 * that still shows it in the window the user already has open.
 */
export const outcomeSurfaceFor = (
  visibilitySentToNative: DictationPillVisibility,
): OutcomeSurface =>
  visibilitySentToNative === "hidden" ? "snackbar" : "pill";

export type TerminalOutcomeRoute = {
  outcome: PillOutcome;
  /** False once a newer recording owns the pill. */
  ownsPill: () => boolean;
  visibilitySentToNative: () => DictationPillVisibility;
  sendToPill: (
    outcome: PillOutcome,
    shouldShow: () => boolean,
  ) => Promise<void>;
  /**
   * Bring the window that owns the snackbar on screen. The window can be
   * hidden in the tray while the user watches the pill, and a snackbar in a
   * hidden window is the same as no message at all.
   */
  surfaceWindow: () => void;
  showSnackbar: (outcome: PillOutcome) => void;
  onPillError: (error: unknown) => void;
};

/** Show the outcome on the window, after making sure that window is visible. */
const showOnWindow = (route: TerminalOutcomeRoute): void => {
  route.surfaceWindow();
  route.showSnackbar(route.outcome);
};

/**
 * Routes one terminal outcome to the surface that can show it.
 *
 * The outcome belongs to the recording that still owns the pill, so one that
 * lost the pill is dropped instead of landing over the next recording. A pill
 * that rejects the message (no process, no window) is answered on the snackbar:
 * a toast travels the same IPC, so it would be lost the same way.
 */
export const routeTerminalOutcome = (route: TerminalOutcomeRoute): void => {
  if (!route.ownsPill()) return;
  if (outcomeSurfaceFor(route.visibilitySentToNative()) === "snackbar") {
    showOnWindow(route);
    return;
  }
  void route
    .sendToPill(route.outcome, route.ownsPill)
    .catch((error: unknown) => {
      route.onPillError(error);
      if (route.ownsPill()) showOnWindow(route);
    });
};
