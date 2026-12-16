import type { BackupRestoreResult } from "@maus-inc/desktop-native-apis";
import { getBackupRepo } from "../../repos";
import {
  applyRestoredBrowserState,
  clearBrowserStateRecoverySnapshot,
  hasPendingBrowserStateRecovery,
  isBrowserStateRollbackError,
  markBrowserStateRecoveryCommitted,
  markBrowserStateRecoveryPending,
} from "../../utils/backup-storage.utils";
import {
  awaitStartupRecovery,
  storeRestoreCredentialNotice,
  storeRestoreFailureNotice,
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
  gateAcquired: boolean;
  subsystemsStopped: boolean;
};

const RESTORED_NOT_FINISHED = "restored-not-finished";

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
  // Record the commit point in the browser snapshot before the native marker
  // changes. A restart then agrees with the native side about which state is
  // live, whether it happens before or after the marker write.
  markBrowserStateRecoveryCommitted();
  await getBackupRepo().markRestoreApplied();
  state.markApplied = true;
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

class RestoreAbortError extends Error {
  constructor(readonly abortError: unknown) {
    super("The restore was cancelled, but rollback failed.", {
      cause: abortError,
    });
    this.name = "RestoreAbortError";
  }
}

const abortCancelledRestore = async (): Promise<never> => {
  const abort = await abortProfile();
  if (abort.ok) throw new Error("The restore was cancelled.");
  throw new RestoreAbortError(abort.error);
};

const clearRecoverySnapshotQuietly = (): void => {
  try {
    clearBrowserStateRecoverySnapshot();
  } catch (error) {
    getLogger().error(
      "Failed to clear the browser-state recovery snapshot",
      error,
    );
  }
};

const reloaded = (failureNotice?: string): RestoreBackupOutcome => {
  if (failureNotice) storeRestoreFailureNotice(failureNotice);
  reloadWindow();
  return { status: "reloaded", message: failureNotice, keepGateClosed: true };
};

const combineFailureMessages = (...errors: unknown[]): string => {
  const messages: string[] = [];
  for (const error of errors) {
    if (error == null) continue;
    const message = backupErrorMessage(error);
    if (message && !messages.includes(message)) messages.push(message);
  }
  return messages.join(" ");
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
  if (abort.ok) return reloaded(backupErrorMessage(error));
  return failedWithMessage(combineFailureMessages(error, abort.error), true);
};

const isAlreadyCommitted = (error: unknown): boolean =>
  /already reached its commit point/i.test(
    error instanceof Error ? error.message : String(error),
  );

const handleBrowserAppliedFailure = async (
  error: unknown,
  rollbackBrowser: (() => void) | null,
): Promise<RestoreBackupOutcome> => {
  const abort = await abortProfile();
  if (!abort.ok) {
    // The native marker already reached `applied`, so rollback cannot run.
    // A reload lets startup recovery keep the new profile and reconcile the
    // browser snapshot, instead of forcing the previous browser state onto it.
    if (isAlreadyCommitted(abort.error)) return reloaded();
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
      reason: RESTORED_NOT_FINISHED,
      message: combineFailureMessages(error, abort.error),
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
      message: backupErrorMessage(error),
      keepGateClosed: true,
    };
  }
  return reloaded(backupErrorMessage(error));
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
  const applyError = isBrowserStateRollbackError(error)
    ? error.applyError
    : error;
  const abort = await abortProfile();
  if (abort.ok) {
    return {
      status: "failed",
      reason: "browser-rollback-failed",
      message: backupErrorMessage(applyError),
      keepGateClosed: true,
    };
  }
  return failedWithMessage(
    combineFailureMessages(applyError, abort.error),
    true,
  );
};

const handleUnappliedFailure = (error: unknown): RestoreBackupOutcome => {
  const message = backupErrorMessage(error);
  if (message.toLowerCase().includes("automatic rollback also failed")) {
    getLogger().error("Failed to restore a backup", error);
    // The native profile is in an unknown state and the next launch must
    // finish recovery. Leave the listener stopped until that restart.
    return { status: "failed", message, keepGateClosed: true };
  }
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
  if (error instanceof RestoreAbortError) {
    getLogger().error("Failed to roll back a cancelled restore", error);
    return {
      status: "failed",
      message: getIntl().formatMessage({
        defaultMessage:
          "The restore was cancelled, but mausVoice could not restore the previous profile. Restart mausVoice before trying again.",
      }),
      keepGateClosed: true,
    };
  }
  if (isBackupCancellation(backupErrorMessage(error))) {
    return { status: "cancelled", keepGateClosed: false };
  }
  if (isBrowserStateRollbackError(error)) {
    return handleBrowserRollbackFailure(error);
  }
  if (state.restoredNative && !state.browserApplied) {
    getLogger().error("Failed to apply restored browser state", error);
    return handleNativeOnlyFailure(error);
  }
  if (state.browserApplied && !state.markApplied) {
    getLogger().error("Failed to finalize the restored profile", error);
    return handleBrowserAppliedFailure(error, rollbackBrowser);
  }
  if (state.browserApplied) {
    getLogger().error("Failed to finalize the restored profile", error);
    return {
      status: "failed",
      reason: RESTORED_NOT_FINISHED,
      message: backupErrorMessage(error),
      keepGateClosed: true,
    };
  }
  return handleUnappliedFailure(error);
};

export const restoreBackupProfile = async (
  archive: string,
  password: string,
  expected?: { sizeBytes: number; modifiedMs: number; sha256: string },
  isCancelled: () => boolean = () => false,
): Promise<RestoreBackupOutcome> => {
  const state: RestoreProgress = {
    restoredNative: false,
    browserApplied: false,
    markApplied: false,
    gateAcquired: false,
    subsystemsStopped: false,
  };
  let release: (() => void) | null = null;
  let rollbackBrowser: (() => void) | null = null;
  let keepGateClosed = false;
  let failureNotice: string | null = null;
  const throwIfCancelled = (): void => {
    if (isCancelled()) throw new Error("The restore was cancelled.");
  };
  try {
    await awaitStartupRecovery();
    throwIfCancelled();
    if (hasPendingBrowserStateRecovery()) {
      throw new Error(
        getIntl().formatMessage({
          defaultMessage:
            "A previous restore still needs to finish. Restart mausVoice before restoring again.",
        }),
      );
    }
    release = await beginLocalDataRestore();
    state.gateAcquired = true;
    throwIfCancelled();
    await stopSubsystems(state);
    throwIfCancelled();
    const result = await getBackupRepo().restore(archive, password, expected);
    state.restoredNative = true;
    if (isCancelled()) {
      await abortCancelledRestore();
    }
    rollbackBrowser = applyBrowserState(result);
    state.browserApplied = true;
    await recordApplied(state);
    await getBackupRepo().completeRestore();
    clearRecoverySnapshotQuietly();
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
      if (state.gateAcquired || state.subsystemsStopped) {
        // Closing the gate tears down the linked session, and stopping local
        // data also stops the native listener. Only a reload rebuilds both, so
        // every failure or cancellation after gate admission reloads.
        if (failureNotice) storeRestoreFailureNotice(failureNotice);
        reloadWindow();
      }
    }
  }
};
