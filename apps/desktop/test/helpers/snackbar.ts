import { getAppState } from "../../src/store";

/**
 * The message of the newest queued snackbar.
 *
 * Assertions read the queue, which is what `SnackbarEmitter` walks, rather than
 * a separate scalar: a scalar mirror can agree with the last call while the
 * queue that actually reaches the screen says something else.
 */
export const latestSnackbarMessage = (): string | undefined => {
  const { snackbarRequests } = getAppState();
  return snackbarRequests[snackbarRequests.length - 1]?.message;
};
