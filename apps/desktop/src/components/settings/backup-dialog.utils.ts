import { produceAppState } from "../../store";
import { getBackupRepo } from "../../repos";
import { getIntl } from "../../i18n/intl";
import {
  BackupStorageReadError,
  BackupValidationError,
} from "../../utils/backup-storage.utils";
import { getLogger } from "../../utils/log.utils";

export const BACKUP_MIN_PASSWORD_LENGTH = 8;
const BACKUP_MAX_PASSWORD_LENGTH = 1024;

export const clampBackupPassword = (value: string): string =>
  Array.from(value).slice(0, BACKUP_MAX_PASSWORD_LENGTH).join("");

type BackupDialogFlag = "createBackupDialogOpen" | "restoreBackupDialogOpen";

export const closeBackupDialog = (flag: BackupDialogFlag): void => {
  produceAppState((draft) => {
    draft.settings[flag] = false;
  });
};

export const localizeLocalDataGateMessage = (
  message: string,
): string | null => {
  if (/Only the main window can restore local data/i.test(message)) {
    return getIntl().formatMessage({
      defaultMessage: "Restore the backup from the main mausVoice window.",
    });
  }
  if (
    /Browser storage is unavailable, so local data cannot be restored/i.test(
      message,
    )
  ) {
    return getIntl().formatMessage({
      defaultMessage:
        "mausVoice cannot reach this computer's storage, so the backup was not restored.",
    });
  }
  if (/Finish the pending local-data clear before restoring/i.test(message)) {
    return getIntl().formatMessage({
      defaultMessage: "Finish clearing local data before restoring a backup.",
    });
  }
  if (/Unable to confirm that no local-data clear is pending/i.test(message)) {
    return getIntl().formatMessage({
      defaultMessage:
        "mausVoice could not confirm that clearing local data finished, so the backup was not restored. Restart mausVoice and try again.",
    });
  }
  if (/Finish the restore before clearing local data/i.test(message)) {
    return getIntl().formatMessage({
      defaultMessage: "Finish restoring the backup before clearing local data.",
    });
  }
  return null;
};

export const backupErrorMessage = (error: unknown): string => {
  if (error instanceof BackupValidationError) {
    switch (error.code) {
      case "store-invalid-json":
      case "store-not-object":
        return getIntl().formatMessage({
          defaultMessage:
            "mausVoice could not read the restored preferences. Restore the backup again.",
        });
      case "settings-invalid-json":
      case "settings-not-object":
      case "settings-non-text":
        return getIntl().formatMessage({
          defaultMessage:
            "mausVoice could not read the restored settings. Restore the backup again.",
        });
      case "settings-unexpected-key":
        return getIntl().formatMessage({
          defaultMessage:
            "mausVoice found a setting it cannot restore. Restore the backup again.",
        });
    }
  }
  if (error instanceof BackupStorageReadError) {
    if (error.field === "preferences") {
      return getIntl().formatMessage({
        defaultMessage:
          "mausVoice could not read the saved preferences for the backup.",
      });
    }
    return getIntl().formatMessage({
      defaultMessage:
        "mausVoice could not read the saved settings for the backup.",
    });
  }
  const message = error instanceof Error ? error.message : String(error);
  return localizeLocalDataGateMessage(message) ?? message;
};

export const isNativeRollbackFailure = (message: string): boolean =>
  message.toLowerCase().includes("automatic rollback also failed");

export const isBackupCancellation = (message: string): boolean => {
  const normalized = message.toLowerCase();
  return (
    normalized.includes("cancelled") && !isNativeRollbackFailure(normalized)
  );
};

export const cancelBackupOperation = async (): Promise<boolean> => {
  try {
    return await getBackupRepo().cancel();
  } catch (error) {
    getLogger().error("Failed to cancel the backup operation", error);
    return false;
  }
};
