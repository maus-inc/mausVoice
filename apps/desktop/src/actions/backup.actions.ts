import type {
  BackupCreateResult,
  BackupPreview,
} from "@maus-inc/desktop-native-apis";
import { getBackupRepo } from "../repos";
import type {
  CreateBackupInput,
  PickedBackupDestination,
} from "../repos/backup.repo";
import {
  INITIAL_CREATE_BACKUP_DIALOG_STATE,
  INITIAL_RESTORE_BACKUP_DIALOG_STATE,
  type CreateBackupDialogState,
  type RestoreBackupDialogState,
} from "../state/backup.state";
import { produceAppState } from "../store";
import { readRestartRequired } from "../utils/backup-restart.utils";
import { getLogger } from "../utils/log.utils";

export type BackupCancelOutcome = "cancelled" | "not-running" | "failed";

export const updateCreateBackupDialog = (
  patch: Partial<CreateBackupDialogState>,
): void => {
  produceAppState((draft) => {
    Object.assign(draft.settings.backupDialogs.create, patch);
  });
};

export const resetCreateBackupDialog = (): void => {
  produceAppState((draft) => {
    draft.settings.backupDialogs.create = {
      ...INITIAL_CREATE_BACKUP_DIALOG_STATE,
    };
  });
};

export const updateRestoreBackupDialog = (
  patch: Partial<RestoreBackupDialogState>,
): void => {
  produceAppState((draft) => {
    Object.assign(draft.settings.backupDialogs.restore, patch);
  });
};

export const resetRestoreBackupDialog = (): void => {
  produceAppState((draft) => {
    draft.settings.backupDialogs.restore = {
      ...INITIAL_RESTORE_BACKUP_DIALOG_STATE,
      restartRequired: readRestartRequired(),
    };
  });
};

export const pickBackupDestination =
  (): Promise<PickedBackupDestination | null> =>
    getBackupRepo().pickDestination();

export const pickBackupArchive = (): Promise<string | null> =>
  getBackupRepo().pickArchive();

export const createBackupArchive = (
  input: CreateBackupInput,
): Promise<BackupCreateResult> => getBackupRepo().create(input);

export const inspectBackupArchive = (
  archive: string,
  password: string,
): Promise<BackupPreview> => getBackupRepo().inspect(archive, password);

export const cancelBackupOperation = async (): Promise<BackupCancelOutcome> => {
  try {
    return (await getBackupRepo().cancel()) ? "cancelled" : "not-running";
  } catch (error) {
    getLogger().error("Failed to cancel the backup operation", error);
    return "failed";
  }
};
