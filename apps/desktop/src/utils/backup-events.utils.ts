import { listen } from "@tauri-apps/api/event";
import { showToast } from "../actions/toast.actions";
import { getIntl } from "../i18n/intl";
import { getBackupRepo } from "../repos";
import { BACKUP_RESTORED_EVENT } from "../repos/backup.repo";
import {
  clearBrowserStateRecoverySnapshot,
  hasPendingBrowserStateRecovery,
  restoreBrowserStateFromRecoverySnapshot,
} from "./backup-storage.utils";
import { isMainLocalDataWindow } from "./local-data-write-gate";
import { getLogger } from "./log.utils";

/**
 * A restore replaces the whole profile. The window that started it applies the
 * restored browser state and reloads itself; every other window reloads here so
 * none keeps rendering a profile that no longer exists.
 */
export const installBackupRestoredListener = (): void => {
  if (typeof window === "undefined") return;
  void listen(BACKUP_RESTORED_EVENT, () => {
    window.location.reload();
  }).catch((error) => {
    getLogger().error("Failed to subscribe to backup restore events", error);
  });
};

const RECOVERY_RETRY_DELAYS_MS = [0, 500, 1500, 3000, 5000] as const;
const RECOVERY_RETRY_INTERVAL_MS = 30_000;

const recoveryRetryDelay = (attempt: number): number =>
  RECOVERY_RETRY_DELAYS_MS[attempt] ?? RECOVERY_RETRY_INTERVAL_MS;

const BUSY_MARKERS = ["already running", "operation is running", "busy"];

const isBusyError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  return BUSY_MARKERS.some((marker) => lower.includes(marker));
};

const showRestartRequired = (): void => {
  void showToast({
    message: getIntl().formatMessage({
      defaultMessage:
        "mausVoice could not finish an interrupted restore. Restart mausVoice to reopen local writes.",
    }),
    toastType: "error",
  }).catch((error) => {
    getLogger().error("Failed to show the restore recovery message", error);
  });
};

const recoverWithRetries = async (): Promise<string | null> => {
  for (let attempt = 0; ; attempt += 1) {
    const delay = recoveryRetryDelay(attempt);
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      return await getBackupRepo().recoverPendingRestore();
    } catch (error) {
      if (!isBusyError(error)) {
        getLogger().error(
          "Failed to recover an interrupted backup restore",
          error,
        );
        showRestartRequired();
        return null;
      }
    }
  }
};

const finishBrowserState = (outcome: string): boolean => {
  try {
    const restoreSnapshot =
      outcome === "rolled-back" ||
      (outcome !== "completed" && hasPendingBrowserStateRecovery());
    if (restoreSnapshot) {
      restoreBrowserStateFromRecoverySnapshot();
    } else {
      clearBrowserStateRecoverySnapshot();
    }
  } catch (error) {
    getLogger().error(
      "Failed to finish the browser state for an interrupted restore",
      error,
    );
  }
  return outcome === "rolled-back" || outcome === "completed";
};

/**
 * A WebView reload during a restore loses the page that would have called
 * complete or abort. The native marker still knows what to do, so finish it
 * here. Retries cover the window where the original restore command is still
 * running and the backup operation lease is busy.
 */
export const recoverPendingRestoreAtStartup = async (): Promise<void> => {
  if (typeof window === "undefined" || !isMainLocalDataWindow()) return;
  const outcome = await recoverWithRetries();
  if (outcome === null) return;
  if (finishBrowserState(outcome)) {
    window.location.reload();
  }
};
