// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  repo: {
    restore: vi.fn(),
    markRestoreApplied: vi.fn(),
    completeRestore: vi.fn(),
    abortRestore: vi.fn(),
  },
  apply: vi.fn(),
  clearSnapshot: vi.fn(),
  markSnapshot: vi.fn(),
  begin: vi.fn(),
  stop: vi.fn(),
  invoke: vi.fn(),
  storeCredentialNotice: vi.fn(),
  awaitStartupRecovery: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../repos", () => ({
  getBackupRepo: () => mocks.repo,
}));

vi.mock("../../utils/backup-storage.utils", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../utils/backup-storage.utils")>();
  return {
    ...actual,
    applyRestoredBrowserState: (...args: unknown[]) => mocks.apply(...args),
    clearBrowserStateRecoverySnapshot: (...args: unknown[]) =>
      mocks.clearSnapshot(...args),
    markBrowserStateRecoveryPending: (...args: unknown[]) =>
      mocks.markSnapshot(...args),
  };
});

vi.mock("../../utils/local-data-write-gate", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/local-data-write-gate")
  >()),
  beginLocalDataRestore: (...args: unknown[]) => mocks.begin(...args),
}));

vi.mock("../../utils/backup-events.utils", () => ({
  storeRestoreCredentialNotice: (...args: unknown[]) =>
    mocks.storeCredentialNotice(...args),
  awaitStartupRecovery: (...args: unknown[]) =>
    mocks.awaitStartupRecovery(...args),
}));

vi.mock("../../utils/stop-local-data-subsystems", () => ({
  stopLocalDataSubsystems: (...args: unknown[]) => mocks.stop(...args),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));

import { BrowserStateRollbackError } from "../../utils/backup-storage.utils";
import { restoreBackupProfile } from "./restore-backup-operation";

const restored = {
  counts: {
    transcriptions: 1,
    recordings: 1,
    missingRecordings: 0,
    dictionaryTerms: 0,
    tones: 0,
    apiKeys: 0,
    conversations: 0,
    chatMessages: 0,
    pairedDevices: 0,
    appTargets: 0,
    hotkeys: 0,
    dailyActivityDays: 0,
  },
  credentialsRestored: 0,
  credentialIssues: [],
  orphanRecordings: 0,
  frontendIncluded: true,
  frontendState: '{"state":{}}',
  applicationStorage: null,
};

describe("restoreBackupProfile", () => {
  let release: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    release = vi.fn();
    mocks.repo.restore.mockReset();
    mocks.repo.markRestoreApplied.mockReset();
    mocks.repo.completeRestore.mockReset();
    mocks.repo.abortRestore.mockReset();
    mocks.apply.mockReset();
    mocks.clearSnapshot.mockReset();
    mocks.markSnapshot.mockReset();
    mocks.begin.mockReset();
    mocks.stop.mockReset();
    mocks.invoke.mockReset();
    mocks.storeCredentialNotice.mockReset();
    mocks.begin.mockResolvedValue(release);
    mocks.stop.mockResolvedValue(undefined);
    mocks.repo.markRestoreApplied.mockResolvedValue(undefined);
    mocks.repo.completeRestore.mockResolvedValue(undefined);
    mocks.repo.abortRestore.mockResolvedValue(undefined);
    mocks.invoke.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reloads only after the native profile and browser state are committed", async () => {
    const rollback = vi.fn();
    mocks.repo.restore.mockResolvedValue(restored);
    mocks.apply.mockReturnValue(rollback);

    const expected = {
      sizeBytes: 4096,
      modifiedMs: 1_700_000_000_000,
      sha256: "a".repeat(64),
    };
    const outcome = await restoreBackupProfile(
      "/tmp/backup.mvbackup",
      "pw",
      expected,
    );

    expect(outcome).toEqual({ status: "reloaded", keepGateClosed: true });
    expect(mocks.repo.restore).toHaveBeenCalledWith(
      "/tmp/backup.mvbackup",
      "pw",
      expected,
    );
    expect(mocks.apply).toHaveBeenCalledWith({
      localState: restored.frontendState,
      applicationStorage: restored.applicationStorage,
    });
    expect(mocks.repo.markRestoreApplied).toHaveBeenCalledOnce();
    expect(mocks.repo.completeRestore).toHaveBeenCalledOnce();
    expect(mocks.clearSnapshot).toHaveBeenCalledTimes(2);
    expect(mocks.storeCredentialNotice).toHaveBeenCalledWith([]);
    expect(rollback).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("keeps the current browser state when the backup has no frontend payload", async () => {
    mocks.repo.restore.mockResolvedValue({
      ...restored,
      frontendIncluded: false,
      frontendState: null,
      applicationStorage: null,
    });

    const outcome = await restoreBackupProfile("/tmp/backup.mvbackup", "pw");

    expect(outcome).toEqual({ status: "reloaded", keepGateClosed: true });
    expect(mocks.apply).not.toHaveBeenCalled();
    expect(mocks.repo.completeRestore).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
  });

  it("restarts the listener when stopping local data fails", async () => {
    mocks.stop.mockRejectedValue(new Error("Could not stop the listener."));

    const outcome = await restoreBackupProfile("/tmp/backup.mvbackup", "pw");

    expect(outcome).toEqual({
      status: "failed",
      message: "Could not stop the listener.",
      keepGateClosed: false,
    });
    expect(mocks.repo.restore).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith("restart_key_listener");
    expect(release).toHaveBeenCalledOnce();
  });

  it("reopens browser writes when the native restore fails cleanly", async () => {
    mocks.repo.restore.mockRejectedValue(new Error("Restore failed."));

    const outcome = await restoreBackupProfile("/tmp/backup.mvbackup", "pw");

    expect(outcome).toEqual({
      status: "failed",
      message: "Restore failed.",
      keepGateClosed: false,
    });
    expect(mocks.repo.abortRestore).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith("restart_key_listener");
    expect(release).toHaveBeenCalledOnce();
  });

  it("rolls the native profile back and reloads when browser state fails", async () => {
    mocks.repo.restore.mockResolvedValue(restored);
    mocks.apply.mockImplementation(() => {
      throw new Error("The restored store is not an object.");
    });

    const outcome = await restoreBackupProfile("/tmp/backup.mvbackup", "pw");

    expect(outcome).toEqual({ status: "reloaded", keepGateClosed: true });
    expect(mocks.repo.abortRestore).toHaveBeenCalledOnce();
    expect(mocks.repo.completeRestore).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("rolls both sides back when finalizing the restore fails", async () => {
    const rollback = vi.fn();
    mocks.repo.restore.mockResolvedValue(restored);
    mocks.apply.mockReturnValue(rollback);
    mocks.repo.markRestoreApplied.mockRejectedValue(
      new Error("Could not record the restore."),
    );
    mocks.repo.completeRestore.mockRejectedValue(
      new Error("Could not complete the restore."),
    );

    const outcome = await restoreBackupProfile("/tmp/backup.mvbackup", "pw");

    expect(outcome).toEqual({ status: "reloaded", keepGateClosed: true });
    expect(mocks.repo.abortRestore).toHaveBeenCalledOnce();
    expect(rollback).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
  });

  it("keeps the gate closed when the commit point is passed", async () => {
    mocks.repo.restore.mockResolvedValue(restored);
    mocks.apply.mockReturnValue(vi.fn());
    mocks.repo.completeRestore.mockRejectedValue(
      new Error("Could not reopen writes."),
    );

    const outcome = await restoreBackupProfile("/tmp/backup.mvbackup", "pw");

    expect(outcome).toEqual({
      status: "failed",
      reason: "restored-not-finished",
      keepGateClosed: true,
    });
    expect(mocks.repo.abortRestore).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("reports a browser rollback failure instead of reloading a mixed profile", async () => {
    mocks.repo.restore.mockResolvedValue(restored);
    mocks.apply.mockImplementation(() => {
      throw new BrowserStateRollbackError(
        new Error("Could not apply the restored settings."),
        new Error("Could not put the previous settings back."),
      );
    });

    const outcome = await restoreBackupProfile("/tmp/backup.mvbackup", "pw");

    expect(outcome).toEqual({
      status: "failed",
      reason: "browser-rollback-failed",
      keepGateClosed: true,
    });
    expect(mocks.markSnapshot).toHaveBeenCalledOnce();
    expect(mocks.repo.abortRestore).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
  });

  it("keeps the gate closed when rollback cannot finish", async () => {
    mocks.repo.restore.mockResolvedValue(restored);
    mocks.apply.mockImplementation(() => {
      throw new Error("The restored store is not an object.");
    });
    mocks.repo.abortRestore.mockRejectedValue(
      new Error("The restored profile is still waiting."),
    );

    const outcome = await restoreBackupProfile("/tmp/backup.mvbackup", "pw");

    expect(outcome).toEqual({
      status: "failed",
      message: "The restored profile is still waiting.",
      keepGateClosed: true,
    });
    expect(release).not.toHaveBeenCalled();
  });

  it("reports cancellation and reopens writes before the native profile changes", async () => {
    mocks.repo.restore.mockRejectedValue(
      new Error("The backup was cancelled."),
    );

    const outcome = await restoreBackupProfile("/tmp/backup.mvbackup", "pw");

    expect(outcome).toEqual({ status: "cancelled", keepGateClosed: false });
    expect(mocks.invoke).toHaveBeenCalledWith("restart_key_listener");
    expect(release).toHaveBeenCalledOnce();
  });

  it("does not stop subsystems when the write gate cannot be acquired", async () => {
    mocks.begin.mockRejectedValue(new Error("Another operation is running."));

    const outcome = await restoreBackupProfile("/tmp/backup.mvbackup", "pw");

    expect(outcome).toEqual({
      status: "failed",
      message: "Another operation is running.",
      keepGateClosed: false,
    });
    expect(mocks.stop).not.toHaveBeenCalled();
    expect(mocks.repo.restore).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });
});
