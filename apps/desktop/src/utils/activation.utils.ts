import { ActivationController } from "@maus-inc/desktop-utils";

export { ActivationController } from "@maus-inc/desktop-utils";

const lastToggleByKey = new Map<
  string,
  { at: number; operation: "start" | "stop" }
>();

/** Long enough to swallow a double click; short enough to drop nothing real. */
const TOGGLE_DEBOUNCE_MS = 100;

/**
 * Drop a second press of the same control within the debounce window.
 *
 * The window is scoped by the control, and it remembers what the press it holds
 * was resolved to, because the two directions are not symmetric.
 *
 * A repeat of the same operation is the double press this exists for. A stop
 * that follows a start is the release bouncing: the key arrives twice, the first
 * one opens the recording, and spending the second on a stop ends the take a few
 * milliseconds after it began. A start that follows a stop is the opposite case,
 * and it is real -- the pill goes idle the moment a stop hands its take off, so
 * the click that begins the next recording can land inside the window that ended
 * the previous one. Sharing one window for the control made that start
 * disappear; scoping the window by operation alone let the bounce through.
 */
export function debouncedToggle(
  key: string,
  controller: ActivationController,
  operation: "start" | "stop" = "stop",
): boolean {
  const now = Date.now();
  const last = lastToggleByKey.get(key);
  if (
    last !== undefined &&
    now - last.at < TOGGLE_DEBOUNCE_MS &&
    (last.operation === operation ||
      (last.operation === "start" && operation === "stop"))
  ) {
    // The caller reports what happened to the press, so it needs to know this
    // one was dropped rather than performed.
    return false;
  }
  lastToggleByKey.set(key, { at: now, operation });
  controller.toggle();
  return true;
}
