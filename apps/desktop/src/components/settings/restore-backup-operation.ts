import { invoke } from "@tauri-apps/api/core";
import type { BackupRestoreResult } from "@maus-inc/desktop-native-apis";
import { getBackupRepo } from "../../repos";
import {
  applyRestoredBrowserState,
  clearBrowserStateRecoverySnapshot,
  isBrowserStateRollbackError,
  markBrowserStateRecoveryPending,
} from "../../utils/backup-storage.utils";
import {
  awaitStartupRecovery,
  storeRestoreCredentialNotice,
} from "../../utils/backup-events.utils";
import { beginLocalDataRestore } from "../../utils/local-data-write-gate";
import { getIntl } from "../../i18n/intl";
import { getLogger } from "../../utils/log.utils";
import { stopLocalDataSubsystems } from "../../utils/stop-local-data-subsystems";
import {
  backupErrorMessage,
  isBackupCancellation,
} from "./backup-dialog.utils";

export type RestoreBackupOutcome = {
  status: "reloaded" | "cancelled" | "failed";
  reason?: "restored-not-finished" | "browser-rollback-failed";
  message?: string;
  keepGateClosed: boolean;
};

type RestoreProgress = {
  restoredNative: boolean;
  browserApplied: boolean;
  markApplied: boolean;
  subsystemsStopped: boolean;
};

const RESTORED_NOT_FINISHED = "restored-not-finished";
const RESTORE_FAILURE_NOTICE_KEY = "__mausvoice-restore-failure";

const storeRestoreFailureNotice = (message: string): void => {
  try {
    sessionStorage.setItem(RESTORE_FAILURE_NOTICE_KEY, message);
  } catch (error) {
    getLogger().error("Failed to store the restore failure notice", error);
  }
};

const reloadWindow = (): void => {
  window.location.reload();
};

const stopSubsystems = async (state: RestoreProgress): Promise<void> => {
  try {
    await stopLocalDataSubsystems();
  } catch (error) {
    state.subsystemsStopped = true;
    throw error;
  }
  state.subsystemsStopped = true;
};

const applyBrowserState = (
  result: BackupRestoreResult,
): (() => void) | null => {
  if (!result.frontendIncluded) return null;
  return applyRestoredBrowserState({
    localState: result.frontendState,
    applicationStorage: result.applicationStorage,
  });
};

const recordApplied = async (state: RestoreProgress): Promise<void> => {
  try {
    await getBackupRepo().markRestoreApplied();
    state.markApplied = true;
    // The native profile is now committed. A restart keeps it, so the previous
    // browser state must not be restored over the new one.
    clearBrowserStateRecoverySnapshot();
  } catch (error) {
    getLogger().error("Failed to record the applied restore", error);
  }
};

const abortProfile = async (): Promise<{ ok: boolean; error?: unknown }> => {
  try {
    await getBackupRepo().abortRestore();
    return { ok: true };
  } catch (error) {
    getLogger().error("Failed to roll back the restore", error);
    return { ok: false, error };
  }
};

const restartKeyListener = async (): Promise<void> => {
  try {
    await invoke("restart_key_listener");
  } catch (error) {
    getLogger().error("Failed to restart the key listener", error);
  }
};

const reloaded = (): RestoreBackupOutcome => {
  reloadWindow();
  return { status: "reloaded", keepGateClosed: true };
};

const failedWithMessage = (
  error: unknown,
  keepGateClosed: boolean,
): RestoreBackupOutcome => ({
  status: "failed",
  message: backupErrorMessage(error),
  keepGateClosed,
});

const handleNativeOnlyFailure = async (
  error: unknown,
): Promise<RestoreBackupOutcome> => {
  const abort = await abortProfile();
  if (abort.ok) return reloaded();
  return failedWithMessage(abort.error ?? error, true);
};

const handleBrowserAppliedFailure = async (
  rollbackBrowser: (() => void) | null,
): Promise<RestoreBackupOutcome> => {
  const abort = await abortProfile();
  if (!abort.ok) {
    return {
      status: "failed",
      reason: RESTORED_NOT_FINISHED,
      keepGateClosed: true,
    };
  }
  try {
    rollbackBrowser?.();
  } catch (error) {
    getLogger().error("Failed to put back the previous browser state", error);
    try {
      markBrowserStateRecoveryPending();
    } catch (markError) {
      getLogger().error(
        "Failed to keep the browser-state recovery snapshot",
        markError,
      );
    }
    return {
      status: "failed",
      reason: "browser-rollback-failed",
      keepGateClosed: true,
    };
  }
  return reloaded();
};

const handleBrowserRollbackFailure = async (
  error: unknown,
): Promise<RestoreBackupOutcome> => {
  getLogger().error("Failed to put back the previous browser state", error);
  try {
    markBrowserStateRecoveryPending();
  } catch (markError) {
    getLogger().error(
      "Failed to keep the browser-state recovery snapshot",
      markError,
    );
  }
  const abort = await abortProfile();
  if (abort.ok) {
    return {
      status: "failed",
      reason: "browser-rollback-failed",
      keepGateClosed: true,
    };
  }
  return failedWithMessage(abort.error ?? error, true);
};

const handleUnappliedFailure = async (
  error: unknown,
  state: RestoreProgress,
): Promise<RestoreBackupOutcome> => {
  const message = backupErrorMessage(error);
  if (message.toLowerCase().includes("automatic rollback also failed")) {
    getLogger().error("Failed to restore a backup", error);
    // The native profile is in an unknown state and the next launch must
    // finish recovery. Leave the listener stopped until that restart.
    return { status: "failed", message, keepGateClosed: true };
  }
  if (state.subsystemsStopped) await restartKeyListener();
  if (isBackupCancellation(message)) {
    return { status: "cancelled", keepGateClosed: false };
  }
  getLogger().error("Failed to restore a backup", error);
  return { status: "failed", message, keepGateClosed: false };
};

const handleRestoreFailure = async (
  error: unknown,
  state: RestoreProgress,
  rollbackBrowser: (() => void) | null,
): Promise<RestoreBackupOutcome> => {
  if (isBrowserStateRollbackError(error)) {
    return handleBrowserRollbackFailure(error);
  }
  if (state.restoredNative && !state.browserApplied) {
    getLogger().error("Failed to apply restored browser state", error);
    return handleNativeOnlyFailure(error);
  }
  if (state.browserApplied && !state.markApplied) {
    getLogger().error("Failed to finalize the restored profile", error);
    return handleBrowserAppliedFailure(rollbackBrowser);
  }
  if (state.browserApplied) {
    getLogger().error("Failed to finalize the restored profile", error);
    return {
      status: "failed",
      reason: RESTORED_NOT_FINISHED,
      keepGateClosed: true,
    };
  }
  return handleUnappliedFailure(error, state);
};

export const restoreBackupProfile = async (
  archive: string,
  password: string,
  expected?: { sizeBytes: number; modifiedMs: number; sha256: string },
): Promise<RestoreBackupOutcome> => {
  const state: RestoreProgress = {
    restoredNative: false,
    browserApplied: false,
    markApplied: false,
    subsystemsStopped: false,
  };
  let release: (() => void) | null = null;
  let rollbackBrowser: (() => void) | null = null;
  let keepGateClosed = false;
  let failureNotice: string | null = null;
  try {
    await awaitStartupRecovery();
    release = await beginLocalDataRestore();
    await stopSubsystems(state);
    const result = await getBackupRepo().restore(archive, password, expected);
    state.restoredNative = true;
    rollbackBrowser = applyBrowserState(result);
    state.browserApplied = true;
    await recordApplied(state);
    await getBackupRepo().completeRestore();
    try {
      clearBrowserStateRecoverySnapshot();
    } catch (error) {
      getLogger().error(
        "Failed to clear the browser-state recovery snapshot",
        error,
      );
    }
    storeRestoreCredentialNotice(result.credentialIssues);
    keepGateClosed = true;
    return reloaded();
  } catch (error) {
    const outcome = await handleRestoreFailure(error, state, rollbackBrowser);
    keepGateClosed = outcome.keepGateClosed;
    failureNotice =
      outcome.status === "cancelled"
        ? getIntl().formatMessage({
            defaultMessage:
              "Restore cancelled. Your previous profile was restored.",
          })
        : (outcome.message ?? null);
    return outcome;
  } finally {
    if (!keepGateClosed) {
      release?.();
      if (state.subsystemsStopped && state.restoredNative) {
        // A native replacement needs a reload so the renderer rebuilds against
        // the profile that is now live. Failures before that point restart the
        // key listener in place and keep the dialog feedback visible.
        if (failureNotice) storeRestoreFailureNotice(failureNotice);
        reloadWindow();
      }
    }
  }
};
