import { ActivationController } from "@maus-inc/desktop-utils";

export { ActivationController } from "@maus-inc/desktop-utils";

const lastToggleByKey = new Map<string, number>();

/**
 * Drop a second press of the same control within the debounce window.
 *
 * The window is scoped by the operation the press was resolved to, not by the
 * control alone. A stop and the start that follows it are different operations
 * even when they land less than 100ms apart -- the pill goes idle the moment the
 * stop hands its take off, so the click that begins the next recording can be
 * that close to the click that ended the previous one. Sharing a window made the
 * start disappear.
 */
export function debouncedToggle(
  key: string,
  controller: ActivationController,
  operation: "start" | "stop" = "stop",
): void {
  const scoped = `${key}:${operation}`;
  const now = Date.now();
  const lastToggle = lastToggleByKey.get(scoped) ?? 0;
  if (now - lastToggle < 100) {
    return;
  }
  lastToggleByKey.set(scoped, now);
  controller.toggle();
}
