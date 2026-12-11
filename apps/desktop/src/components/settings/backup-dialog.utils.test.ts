import { describe, expect, it, vi } from "vitest";
import { BackupValidationError } from "../../utils/backup-storage.utils";

vi.mock("../../store", () => ({ produceAppState: vi.fn() }));
vi.mock("../../repos", () => ({ getBackupRepo: () => ({}) }));
vi.mock("../../i18n/intl", () => ({
  getIntl: () => ({
    formatMessage: ({ defaultMessage }: { defaultMessage: string }) =>
      defaultMessage,
  }),
}));

import { backupErrorMessage } from "./backup-dialog.utils";

describe("backupErrorMessage", () => {
  it("names the failed preference read", () => {
    const message =
      "mausVoice could not read the restored preferences. Restore the backup again.";
    expect(
      backupErrorMessage(new BackupValidationError("store-invalid-json")),
    ).toBe(message);
    expect(
      backupErrorMessage(new BackupValidationError("store-not-object")),
    ).toBe(message);
  });

  it("names a malformed settings payload", () => {
    const message =
      "mausVoice could not read the restored settings. Restore the backup again.";
    expect(
      backupErrorMessage(new BackupValidationError("settings-invalid-json")),
    ).toBe(message);
    expect(
      backupErrorMessage(new BackupValidationError("settings-not-object")),
    ).toBe(message);
    expect(
      backupErrorMessage(new BackupValidationError("settings-non-text")),
    ).toBe(message);
  });

  it("names an unsupported settings key", () => {
    expect(
      backupErrorMessage(new BackupValidationError("settings-unexpected-key")),
    ).toBe(
      "mausVoice found a setting it cannot restore. Restore the backup again.",
    );
  });
});
