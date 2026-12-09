import { produceAppState } from "../../store";
import { getBackupRepo } from "../../repos";
import { getLogger } from "../../utils/log.utils";

export const BACKUP_MIN_PASSWORD_LENGTH = 8;

type BackupDialogFlag = "createBackupDialogOpen" | "restoreBackupDialogOpen";

export const closeBackupDialog = (flag: BackupDialogFlag): void => {
  produceAppState((draft) => {
    draft.settings[flag] = false;
  });
};

export const backupErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const isBackupCancellation = (message: string): boolean =>
  message.toLowerCase().includes("cancelled");

export const cancelBackupOperation = async (): Promise<void> => {
  try {
    await getBackupRepo().cancel();
  } catch (error) {
    getLogger().error("Failed to cancel the backup operation", error);
  }
};
