import { listen } from "@tauri-apps/api/event";
import { showToast } from "../actions/toast.actions";
import { getIntl } from "../i18n/intl";
import { getBackupRepo } from "../repos";
import { BACKUP_RESTORED_EVENT } from "../repos/backup.repo";
import {
  RESTORE_CREDENTIAL_NOTICE_STORAGE_KEY,
  clearBrowserStateRecoverySnapshot,
  hasPendingBrowserStateRecovery,
  markBrowserStateRecoveryPending,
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

const BUSY_MARKERS = ["another backup or restore is already running"];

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

export const storeRestoreCredentialNotice = (issues: string[]): void => {
  if (issues.length === 0 || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      RESTORE_CREDENTIAL_NOTICE_STORAGE_KEY,
      JSON.stringify(issues),
    );
  } catch (error) {
    getLogger().error("Failed to store the restore credential notice", error);
  }
};

type RestoreCredentialNotice = { issues: string[]; raw: string | null };

const readRestoreCredentialNotice = (): RestoreCredentialNotice => {
  if (typeof localStorage === "undefined") return { issues: [], raw: null };
  try {
    const raw = localStorage.getItem(RESTORE_CREDENTIAL_NOTICE_STORAGE_KEY);
    if (!raw) return { issues: [], raw: null };
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { issues: [], raw: null };
    return {
      issues: parsed.filter(
        (issue): issue is string => typeof issue === "string",
      ),
      raw,
    };
  } catch (error) {
    getLogger().error("Failed to read the restore credential notice", error);
    return { issues: [], raw: null };
  }
};

const clearRestoreCredentialNotice = (expected: string | null): void => {
  try {
    if (
      localStorage.getItem(RESTORE_CREDENTIAL_NOTICE_STORAGE_KEY) !== expected
    ) {
      return;
    }
    localStorage.removeItem(RESTORE_CREDENTIAL_NOTICE_STORAGE_KEY);
  } catch (error) {
    getLogger().error("Failed to clear the restore credential notice", error);
  }
};

const showRestoreCredentialNotice = (): void => {
  const { issues, raw } = readRestoreCredentialNotice();
  if (issues.length === 0) return;
  void showToast({
    message: getIntl().formatMessage(
      {
        defaultMessage:
          "Some stored keys could not be restored: {issues}. Open Settings to enter them again.",
      },
      { issues: issues.join("; ") },
    ),
    toastType: "error",
    duration: 10_000,
  })
    .then(() => clearRestoreCredentialNotice(raw))
    .catch((error) => {
      getLogger().error("Failed to show the restore credential notice", error);
    });
};

const RESTORE_FAILURE_NOTICE_STORAGE_KEY = "__mausvoice-restore-failure";

export const storeRestoreFailureNotice = (message: string): void => {
  try {
    sessionStorage.setItem(RESTORE_FAILURE_NOTICE_STORAGE_KEY, message);
  } catch (error) {
    getLogger().error("Failed to store the restore failure notice", error);
  }
};

const showRestoreFailureNotice = (): void => {
  if (typeof sessionStorage === "undefined") return;
  const message = sessionStorage.getItem(RESTORE_FAILURE_NOTICE_STORAGE_KEY);
  if (!message) return;
  void showToast({
    message,
    toastType: "error",
    duration: 10_000,
  })
    .then(() => sessionStorage.removeItem(RESTORE_FAILURE_NOTICE_STORAGE_KEY))
    .catch((error) => {
      getLogger().error("Failed to show the restore failure notice", error);
    });
};

const markRollbackPending = (outcome: string): boolean => {
  if (outcome !== "rolled-back") return false;
  // Keep the snapshot pending until the restore finishes. A crash while the
  // browser state is being put back must retry on the next launch.
  markBrowserStateRecoveryPending();
  return true;
};

const hasPendingBrowserStateRecoverySafely = (): boolean => {
  try {
    return hasPendingBrowserStateRecovery();
  } catch (error) {
    getLogger().error(
      "Failed to read the browser-state recovery snapshot",
      error,
    );
    return true;
  }
};

const keepSnapshotPending = (markedPending: boolean): void => {
  if (markedPending) return;
  try {
    // A throw can leave the snapshot partly applied. Mark it so the next launch
    // retries instead of clearing the only copy of the old state.
    markBrowserStateRecoveryPending();
  } catch (markError) {
    getLogger().error(
      "Failed to keep the browser-state recovery snapshot",
      markError,
    );
  }
};

type BrowserStateFinish = { reload: boolean; reconciled: boolean };

const finishBrowserState = (outcome: string): BrowserStateFinish => {
  const restoreSnapshot =
    outcome === "rolled-back" ||
    (outcome !== "completed" && hasPendingBrowserStateRecoverySafely());
  let reload = outcome === "completed";
  let reconciled: boolean;
  let markedPending = false;
  try {
    if (restoreSnapshot) {
      markedPending = markRollbackPending(outcome);
      const restored = restoreBrowserStateFromRecoverySnapshot();
      reload = restored || reload;
      reconciled = true;
    } else {
      clearBrowserStateRecoverySnapshot();
      reconciled = true;
    }
  } catch (error) {
    getLogger().error(
      "Failed to finish the browser state for an interrupted restore",
      error,
    );
    reconciled = false;
    if (restoreSnapshot) {
      keepSnapshotPending(markedPending);
      showRestartRequired();
      reload = true;
    }
  }
  return { reload, reconciled };
};

/**
 * A WebView reload during a restore loses the page that would have called
 * complete or abort. The native marker still knows what to do, so finish it
 * here. Retries cover the window where the original restore command is still
 * running and the backup operation lease is busy.
 */
let startupRecovery: Promise<void> | null = null;

const RECOVERY_RELOAD_ATTEMPT_KEY = "__mausvoice-restore-recovery-reload";

const readRecoveryReloadAttempts = (): number => {
  try {
    return Number(sessionStorage.getItem(RECOVERY_RELOAD_ATTEMPT_KEY) ?? "0");
  } catch {
    return 0;
  }
};

const recordRecoveryReloadAttempt = (): boolean => {
  try {
    sessionStorage.setItem(
      RECOVERY_RELOAD_ATTEMPT_KEY,
      String(readRecoveryReloadAttempts() + 1),
    );
    return true;
  } catch (error) {
    getLogger().error("Failed to record the restore recovery reload", error);
    return false;
  }
};

const acknowledgeRolledBackRestore = async (
  outcome: string,
  reconciled: boolean,
): Promise<void> => {
  if (
    outcome !== "rolled-back" ||
    !reconciled ||
    hasPendingBrowserStateRecoverySafely()
  ) {
    return;
  }
  try {
    await getBackupRepo().acknowledgeRestoreRollback();
  } catch (error) {
    getLogger().error("Failed to acknowledge the restore rollback", error);
  }
};

const reloadAfterRecovery = (recovered = false): void => {
  if (!recovered) {
    if (readRecoveryReloadAttempts() > 0) {
      showRestartRequired();
      return;
    }
    if (!recordRecoveryReloadAttempt()) {
      showRestartRequired();
      return;
    }
  }
  window.location.reload();
};

const clearRecoveryReloadAttempts = (): void => {
  try {
    sessionStorage.removeItem(RECOVERY_RELOAD_ATTEMPT_KEY);
  } catch {
    // Session storage is unavailable, so there is no stored counter to clear.
  }
};

const runStartupRecovery = async (): Promise<void> => {
  if (typeof window === "undefined" || !isMainLocalDataWindow()) return;
  const outcome = await recoverWithRetries();
  if (outcome === null) return;
  const { reload, reconciled } = finishBrowserState(outcome);
  await acknowledgeRolledBackRestore(outcome, reconciled);
  if (reload) {
    // A restored browser snapshot must reload even after an earlier attempt,
    // or the live store keeps the pre-recovery settings.
    if (outcome !== "completed" && reconciled) {
      clearRecoveryReloadAttempts();
      reloadAfterRecovery(true);
    } else {
      reloadAfterRecovery();
    }
    return;
  }
  clearRecoveryReloadAttempts();
  showRestoreFailureNotice();
  showRestoreCredentialNotice();
};

export const recoverPendingRestoreAtStartup = (): Promise<void> => {
  startupRecovery ??= runStartupRecovery().finally(() => {
    startupRecovery = null;
  });
  return startupRecovery;
};

// Wait for startup reconciliation before a foreground restore can claim the
// operation lease. Otherwise a busy retry can roll back the new restore.
export const awaitStartupRecovery = async (): Promise<void> => {
  if (startupRecovery) await startupRecovery;
};
