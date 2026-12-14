import {
  commands,
  type BackupCreateResult,
  type BackupPreview,
  type BackupRestoreResult,
  type Result,
} from "@maus-inc/desktop-native-apis";
import { BaseRepo } from "./base.repo";

export const BACKUP_PROGRESS_EVENT = "backup-progress";
export const BACKUP_RESTORED_EVENT = "backup-restored";

export type BackupRestoreRecovery = "none" | "rolled-back" | "completed";

export type BackupProgressPayload = {
  operation: string;
  stage: string;
  processedBytes: number;
  totalBytes: number;
};

export type PickedBackupDestination = {
  path: string;
  replaceExisting: boolean;
};

export type CreateBackupInput = {
  destination: string;
  password: string;
  includeModels: boolean;
  replaceExisting: boolean;
  frontendState: string | null;
  applicationStorage: string | null;
};

const unwrap = <T>(result: Result<T, string>): T => {
  if (result.status === "error") throw new Error(result.error);
  return result.data;
};

export abstract class BaseBackupRepo extends BaseRepo {
  abstract pickDestination(): Promise<PickedBackupDestination | null>;
  abstract pickArchive(): Promise<string | null>;
  abstract create(input: CreateBackupInput): Promise<BackupCreateResult>;
  abstract inspect(archive: string, password: string): Promise<BackupPreview>;
  abstract restore(
    archive: string,
    password: string,
    expected?: { sizeBytes: number; modifiedMs: number; sha256: string },
  ): Promise<BackupRestoreResult>;
  abstract markRestoreApplied(): Promise<void>;
  abstract completeRestore(): Promise<void>;
  abstract abortRestore(): Promise<void>;
  abstract recoverPendingRestore(): Promise<BackupRestoreRecovery>;
  abstract acknowledgeRestoreRollback(): Promise<void>;
  abstract cancel(): Promise<boolean>;
}

export class LocalBackupRepo extends BaseBackupRepo {
  pickDestination(): Promise<PickedBackupDestination | null> {
    return commands.backupPickDestination();
  }

  pickArchive(): Promise<string | null> {
    return commands.backupPickArchive();
  }

  async create(input: CreateBackupInput): Promise<BackupCreateResult> {
    return unwrap(
      await commands.backupCreate({
        destination: input.destination,
        password: input.password,
        includeModels: input.includeModels,
        replaceExisting: input.replaceExisting,
        frontendState: input.frontendState,
        applicationStorage: input.applicationStorage,
      }),
    );
  }

  async inspect(archive: string, password: string): Promise<BackupPreview> {
    return unwrap(await commands.backupInspect(archive, password));
  }

  async restore(
    archive: string,
    password: string,
    expected?: { sizeBytes: number; modifiedMs: number; sha256: string },
  ): Promise<BackupRestoreResult> {
    return unwrap(
      await commands.backupRestore(
        archive,
        password,
        expected?.sizeBytes ?? null,
        expected?.modifiedMs ?? null,
        expected?.sha256 ?? null,
      ),
    );
  }

  async markRestoreApplied(): Promise<void> {
    unwrap(await commands.backupMarkRestoreApplied());
  }

  async completeRestore(): Promise<void> {
    unwrap(await commands.backupCompleteRestore());
  }

  async abortRestore(): Promise<void> {
    unwrap(await commands.backupAbortRestore());
  }

  async acknowledgeRestoreRollback(): Promise<void> {
    unwrap(await commands.backupAcknowledgeRestoreRollback());
  }

  async recoverPendingRestore(): Promise<BackupRestoreRecovery> {
    return unwrap(
      await commands.backupRecoverRestore(),
    ) as BackupRestoreRecovery;
  }

  cancel(): Promise<boolean> {
    return commands.backupCancel();
  }
}
