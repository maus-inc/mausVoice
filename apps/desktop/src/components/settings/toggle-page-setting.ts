import type { ChangeEvent } from "react";
import { logOnRejection } from "../../utils/promise.utils";

/**
 * Shared settings-page toggle wrapper. Logs a rejected action under its
 * label instead of leaving an unhandled rejection, and keeps the two
 * settings pages from drifting apart on that behavior.
 */
export const togglePageSetting =
  (action: (enabled: boolean) => Promise<void> | void, label: string) =>
  (event: ChangeEvent<HTMLInputElement>) => {
    logOnRejection(Promise.resolve(action(event.target.checked)), label);
  };
