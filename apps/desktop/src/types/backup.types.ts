export type BackupProgressState = {
  stage: string;
  processedBytes: number;
  totalBytes: number;
};

export type BackupCreateStep = "destination" | "password";
