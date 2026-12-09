// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recoverPendingRestore: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("../repos", () => ({
  getBackupRepo: () => ({
    recoverPendingRestore: mocks.recoverPendingRestore,
  }),
}));

vi.mock("../repos/backup.repo", () => ({
  BACKUP_RESTORED_EVENT: "backup-restored",
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

vi.mock("./log.utils", () => ({
  getLogger: () => ({ error: mocks.logError }),
}));

vi.mock("./local-data-write-gate", () => ({
  isMainLocalDataWindow: () => true,
}));

import { recoverPendingRestoreAtStartup } from "./backup-events.utils";

describe("backup restore startup recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does nothing when no restore was interrupted", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore.mockResolvedValue("none");

    await recoverPendingRestoreAtStartup();

    expect(mocks.recoverPendingRestore).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it("retries while the restore command is still running, then reloads", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValueOnce("completed");

    const recovery = recoverPendingRestoreAtStartup();
    await vi.advanceTimersByTimeAsync(500);
    await recovery;

    expect(mocks.recoverPendingRestore).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(mocks.logError).not.toHaveBeenCalled();
  });
});
