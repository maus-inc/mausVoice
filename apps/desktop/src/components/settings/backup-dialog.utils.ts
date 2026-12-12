import { produceAppState } from "../../store";
import { getBackupRepo } from "../../repos";
import { getIntl } from "../../i18n/intl";
import {
  BackupStorageReadError,
  BackupValidationError,
} from "../../utils/backup-storage.utils";
import { getLogger } from "../../utils/log.utils";

export const BACKUP_MIN_PASSWORD_LENGTH = 8;
export const BACKUP_MAX_PASSWORD_LENGTH = 1024;

export const clampBackupPassword = (value: string): string =>
  Array.from(value).slice(0, BACKUP_MAX_PASSWORD_LENGTH).join("");

type BackupDialogFlag = "createBackupDialogOpen" | "restoreBackupDialogOpen";

export const closeBackupDialog = (flag: BackupDialogFlag): void => {
  produceAppState((draft) => {
    draft.settings[flag] = false;
  });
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
  return error instanceof Error ? error.message : String(error);
};

export const isBackupCancellation = (message: string): boolean =>
  message.toLowerCase().includes("cancelled");

export const cancelBackupOperation = async (): Promise<boolean> => {
  try {
    return await getBackupRepo().cancel();
  } catch (error) {
    getLogger().error("Failed to cancel the backup operation", error);
    return false;
  }
};
