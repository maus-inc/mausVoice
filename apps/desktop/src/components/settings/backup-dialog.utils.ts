import { produceAppState } from "../../store";
import { getBackupRepo } from "../../repos";
import { getIntl } from "../../i18n/intl";
import { BackupStorageReadError } from "../../utils/backup-storage.utils";
import { getLogger } from "../../utils/log.utils";

export const BACKUP_MIN_PASSWORD_LENGTH = 8;

type BackupDialogFlag = "createBackupDialogOpen" | "restoreBackupDialogOpen";

export const closeBackupDialog = (flag: BackupDialogFlag): void => {
  produceAppState((draft) => {
    draft.settings[flag] = false;
  });
};

export const backupErrorMessage = (error: unknown): string => {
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
    await getBackupRepo().cancel();
    return true;
  } catch (error) {
    getLogger().error("Failed to cancel the backup operation", error);
    return false;
  }
};
