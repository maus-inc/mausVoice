import { listen } from "@tauri-apps/api/event";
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

const recoverWithRetries = async (): Promise<string | null> => {
  let lastError: unknown;
  for (const delay of RECOVERY_RETRY_DELAYS_MS) {
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      return await getBackupRepo().recoverPendingRestore();
    } catch (error) {
      lastError = error;
    }
  }
  getLogger().error(
    "Failed to recover an interrupted backup restore",
    lastError,
  );
  return null;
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
