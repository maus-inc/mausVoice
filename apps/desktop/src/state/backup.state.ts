import type {
  BackupCreateResult,
  BackupPreview,
} from "@maus-inc/desktop-native-apis";
import type {
  BackupCreateStep,
  BackupProgressState,
} from "../types/backup.types";

export type CreateBackupDialogState = {
  step: BackupCreateStep;
  destination: string | null;
  replaceExisting: boolean;
  includeModels: boolean;
  password: string;
  confirmation: string;
  busy: boolean;
  pickingDestination: boolean;
  progress: BackupProgressState | null;
  errorMessage: string | null;
  result: BackupCreateResult | null;
  cancelled: boolean;
  revealFailed: boolean;
  revealing: boolean;
  passwordVisible: boolean;
  confirmationVisible: boolean;
};

export type RestoreBackupDialogState = {
  archive: string | null;
  password: string;
  preview: BackupPreview | null;
  inspecting: boolean;
  restoring: boolean;
  progress: BackupProgressState | null;
  errorMessage: string | null;
  confirmation: string;
  cancelled: boolean;
  restartRequired: boolean;
  passwordVisible: boolean;
};

export type BackupDialogsState = {
  create: CreateBackupDialogState;
  restore: RestoreBackupDialogState;
};

export const INITIAL_CREATE_BACKUP_DIALOG_STATE: CreateBackupDialogState = {
  step: "destination",
  destination: null,
  replaceExisting: false,
  includeModels: true,
  password: "",
  confirmation: "",
  busy: false,
  pickingDestination: false,
  progress: null,
  errorMessage: null,
  result: null,
  cancelled: false,
  revealFailed: false,
  revealing: false,
  passwordVisible: false,
  confirmationVisible: false,
};

export const INITIAL_RESTORE_BACKUP_DIALOG_STATE: RestoreBackupDialogState = {
  archive: null,
  password: "",
  preview: null,
  inspecting: false,
  restoring: false,
  progress: null,
  errorMessage: null,
  confirmation: "",
  cancelled: false,
  restartRequired: false,
  passwordVisible: false,
};

export const INITIAL_BACKUP_DIALOGS_STATE: BackupDialogsState = {
  create: INITIAL_CREATE_BACKUP_DIALOG_STATE,
  restore: INITIAL_RESTORE_BACKUP_DIALOG_STATE,
};
