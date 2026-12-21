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
  /** Resolves false when the pill dropped the message before delivery. */
  sendToPill: (
    outcome: PillOutcome,
    shouldShow: () => boolean,
  ) => Promise<boolean>;
  /**
   * Bring the window that owns the snackbar on screen. The window can be
   * hidden in the tray while the user watches the pill, and a snackbar in a
   * hidden window is the same as no message at all.
   */
  surfaceWindow: () => void;
  showSnackbar: (outcome: PillOutcome) => void;
  /**
   * Removes the message the pill just took, for a take that lost the pill
   * during the round trip. The window between the ownership check and the
   * native write is small but real, and a banner that landed after a newer
   * recording started would otherwise sit over that recording.
   */
  retractFromPill: () => void;
  /**
   * Reports a pill delivery failure only. A failure while showing the window is
   * not a pill error and never reaches this callback.
   */
  onPillError: (error: unknown) => void;
};

/** Show the outcome on the window, after making sure that window is visible. */
const showOnWindow = (route: TerminalOutcomeRoute): void => {
  route.surfaceWindow();
  route.showSnackbar(route.outcome);
};

/** True while the pill is the surface that draws the outcome. */
const pillDrawsOutcome = (route: TerminalOutcomeRoute): boolean =>
  outcomeSurfaceFor(route.visibilitySentToNative()) === "pill";

/**
 * Routes one terminal outcome to the surface that can show it.
 *
 * The outcome belongs to the recording that still owns the pill, so one that
 * lost the pill is dropped instead of landing over the next recording. A pill
 * that rejects the message (no process, no window) is answered on the snackbar:
 * a toast travels the same IPC, so it would be lost the same way.
 *
 * A pill hidden while the message waits in the queue is answered there too.
 * The surface is read once when the outcome is produced and again at delivery,
 * because the user can hide the pill in between, and a send that succeeded to a
 * pill that is no longer drawing is still a lost message.
 */
export const routeTerminalOutcome = (route: TerminalOutcomeRoute): void => {
  if (!route.ownsPill()) return;
  if (!pillDrawsOutcome(route)) {
    showOnWindow(route);
    return;
  }
  const stillOurs = (): boolean => route.ownsPill() && pillDrawsOutcome(route);
  void route.sendToPill(route.outcome, stillOurs).then(
    (delivered) => {
      if (!delivered) {
        if (route.ownsPill()) showOnWindow(route);
        return;
      }
      if (!route.ownsPill()) route.retractFromPill();
    },
    (error: unknown) => {
      route.onPillError(error);
      if (route.ownsPill()) showOnWindow(route);
    },
  );
};
