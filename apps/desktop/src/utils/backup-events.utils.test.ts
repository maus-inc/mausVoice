// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recoverPendingRestore: vi.fn(),
  acknowledgeRestoreRollback: vi.fn(),
  restoreBrowserSnapshot: vi.fn(),
  clearBrowserSnapshot: vi.fn(),
  hasPendingBrowserSnapshot: vi.fn(),
  markBrowserSnapshotPending: vi.fn(),
  logError: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock("../repos", () => ({
  getBackupRepo: () => ({
    recoverPendingRestore: mocks.recoverPendingRestore,
    acknowledgeRestoreRollback: mocks.acknowledgeRestoreRollback,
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

vi.mock("../actions/toast.actions", () => ({
  showToast: (...args: unknown[]) => mocks.showToast(...args),
}));

vi.mock("../i18n/intl", () => ({
  getIntl: () => ({
    formatMessage: (
      { defaultMessage }: { defaultMessage: string },
      values?: { issues?: string },
    ) => defaultMessage.replace("{issues}", values?.issues ?? ""),
  }),
}));

vi.mock("./local-data-write-gate", () => ({
  isMainLocalDataWindow: () => true,
}));

vi.mock("./backup-storage.utils", () => ({
  RESTORE_CREDENTIAL_NOTICE_STORAGE_KEY:
    "__mausvoice-restore-credential-notice",
  restoreBrowserStateFromRecoverySnapshot: () => mocks.restoreBrowserSnapshot(),
  clearBrowserStateRecoverySnapshot: () => mocks.clearBrowserSnapshot(),
  hasPendingBrowserStateRecovery: () => mocks.hasPendingBrowserSnapshot(),
  markBrowserStateRecoveryPending: () => mocks.markBrowserSnapshotPending(),
}));

import { recoverPendingRestoreAtStartup } from "./backup-events.utils";

describe("backup restore startup recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    mocks.showToast.mockResolvedValue(undefined);
    mocks.hasPendingBrowserSnapshot.mockReturnValue(false);
    mocks.restoreBrowserSnapshot.mockReturnValue(true);
    mocks.acknowledgeRestoreRollback.mockResolvedValue(undefined);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does nothing when no restore was interrupted", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore.mockResolvedValue("none");

    await recoverPendingRestoreAtStartup();

    expect(mocks.recoverPendingRestore).toHaveBeenCalledTimes(1);
    expect(mocks.hasPendingBrowserSnapshot).toHaveBeenCalledOnce();
    expect(mocks.clearBrowserSnapshot).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it("shows stored restore credential issues once", async () => {
    localStorage.setItem(
      "__mausvoice-restore-credential-notice",
      JSON.stringify(["OpenAI API key could not be decrypted."]),
    );
    vi.stubGlobal("window", { location: { reload: vi.fn() } });
    mocks.recoverPendingRestore.mockResolvedValue("none");

    await recoverPendingRestoreAtStartup();
    await Promise.resolve();

    expect(mocks.showToast).toHaveBeenCalledOnce();
    expect(mocks.showToast.mock.calls[0][0].message).toContain(
      "OpenAI API key could not be decrypted.",
    );
    expect(
      localStorage.getItem("__mausvoice-restore-credential-notice"),
    ).toBeNull();
  });

  it("does not clear a newer credential notice when the older toast resolves", async () => {
    localStorage.setItem(
      "__mausvoice-restore-credential-notice",
      JSON.stringify(["Older key issue."]),
    );
    let resolveToast!: () => void;
    mocks.showToast.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveToast = resolve;
      }),
    );
    vi.stubGlobal("window", { location: { reload: vi.fn() } });
    mocks.recoverPendingRestore.mockResolvedValue("none");

    await recoverPendingRestoreAtStartup();
    localStorage.setItem(
      "__mausvoice-restore-credential-notice",
      JSON.stringify(["Newer key issue."]),
    );
    resolveToast();
    await Promise.resolve();
    await Promise.resolve();

    expect(localStorage.getItem("__mausvoice-restore-credential-notice")).toBe(
      JSON.stringify(["Newer key issue."]),
    );
  });

  it("keeps the credential notice when the toast fails", async () => {
    localStorage.setItem(
      "__mausvoice-restore-credential-notice",
      JSON.stringify(["OpenAI API key could not be decrypted."]),
    );
    vi.stubGlobal("window", { location: { reload: vi.fn() } });
    mocks.recoverPendingRestore.mockResolvedValue("none");
    mocks.showToast.mockRejectedValueOnce(new Error("toast failed"));

    await recoverPendingRestoreAtStartup();
    await Promise.resolve();

    expect(mocks.logError).toHaveBeenCalled();
    expect(
      localStorage.getItem("__mausvoice-restore-credential-notice"),
    ).not.toBeNull();
  });

  it("restores a browser snapshot left by a failed rollback", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore.mockResolvedValue("none");
    mocks.hasPendingBrowserSnapshot.mockReturnValue(true);

    await recoverPendingRestoreAtStartup();

    expect(mocks.restoreBrowserSnapshot).toHaveBeenCalledOnce();
    expect(mocks.clearBrowserSnapshot).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("reloads a rolled-back restore even when restoring the snapshot throws", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore.mockResolvedValue("rolled-back");
    mocks.restoreBrowserSnapshot.mockImplementationOnce(() => {
      throw new Error("localStorage is unavailable");
    });

    await recoverPendingRestoreAtStartup();

    expect(reload).toHaveBeenCalledOnce();
    expect(mocks.logError).toHaveBeenCalledOnce();
    expect(mocks.markBrowserSnapshotPending).toHaveBeenCalledOnce();
    expect(mocks.clearBrowserSnapshot).not.toHaveBeenCalled();
    expect(mocks.acknowledgeRestoreRollback).not.toHaveBeenCalled();
  });

  it("keeps the rollback receipt when the pending check throws", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore.mockResolvedValue("rolled-back");
    mocks.hasPendingBrowserSnapshot.mockImplementation(() => {
      throw new Error("localStorage is unavailable");
    });

    await recoverPendingRestoreAtStartup();

    expect(reload).toHaveBeenCalledOnce();
    expect(mocks.logError).toHaveBeenCalled();
    expect(mocks.acknowledgeRestoreRollback).not.toHaveBeenCalled();
  });

  it("reloads after a successful recovery even when an earlier attempt reloaded", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore.mockResolvedValue("rolled-back");
    sessionStorage.setItem("__mausvoice-restore-recovery-reload", "1");

    await recoverPendingRestoreAtStartup();

    expect(reload).toHaveBeenCalledOnce();
    expect(
      sessionStorage.getItem("__mausvoice-restore-recovery-reload"),
    ).toBeNull();
  });

  it("does not reload when the reload counter cannot be saved", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore.mockResolvedValue("completed");
    const originalSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === "__mausvoice-restore-recovery-reload") {
        throw new Error("storage is unavailable");
      }
      originalSetItem.call(this, key, value);
    });

    await recoverPendingRestoreAtStartup();

    expect(reload).not.toHaveBeenCalled();
    expect(mocks.showToast).toHaveBeenCalledOnce();
    expect(mocks.logError).toHaveBeenCalled();
  });

  it("puts the previous browser state back before reloading a rolled-back restore", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore.mockResolvedValue("rolled-back");

    await recoverPendingRestoreAtStartup();

    expect(mocks.restoreBrowserSnapshot).toHaveBeenCalledOnce();
    expect(mocks.clearBrowserSnapshot).not.toHaveBeenCalled();
    expect(mocks.acknowledgeRestoreRollback).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not reload a rolled-back restore without a browser snapshot", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore.mockResolvedValue("rolled-back");
    mocks.restoreBrowserSnapshot.mockReturnValue(false);

    await recoverPendingRestoreAtStartup();

    expect(mocks.restoreBrowserSnapshot).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it("drops the recovery snapshot when the restore completed", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore.mockResolvedValue("completed");

    await recoverPendingRestoreAtStartup();

    expect(mocks.restoreBrowserSnapshot).not.toHaveBeenCalled();
    expect(mocks.clearBrowserSnapshot).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("stops retrying and asks for a restart on a non-busy failure", async () => {
    vi.stubGlobal("window", { location: { reload: vi.fn() } });
    mocks.recoverPendingRestore.mockRejectedValue(
      new Error("The recovery snapshot cannot be used."),
    );

    await recoverPendingRestoreAtStartup();

    expect(mocks.recoverPendingRestore).toHaveBeenCalledTimes(1);
    expect(mocks.showToast).toHaveBeenCalledOnce();
    expect(mocks.logError).toHaveBeenCalledOnce();
  });

  it("stops retrying when another busy error is not the operation lease", async () => {
    vi.stubGlobal("window", { location: { reload: vi.fn() } });
    mocks.recoverPendingRestore.mockRejectedValue(
      new Error("Local data is being cleared"),
    );

    await recoverPendingRestoreAtStartup();

    expect(mocks.recoverPendingRestore).toHaveBeenCalledTimes(1);
    expect(mocks.showToast).toHaveBeenCalledOnce();
    expect(mocks.logError).toHaveBeenCalledOnce();
  });

  it("retries while the restore command is still running, then reloads", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    mocks.recoverPendingRestore
      .mockRejectedValueOnce(
        new Error("Another backup or restore is already running."),
      )
      .mockResolvedValueOnce("completed");

    const recovery = recoverPendingRestoreAtStartup();
    await vi.advanceTimersByTimeAsync(500);
    await recovery;

    expect(mocks.recoverPendingRestore).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(mocks.logError).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("shares one recovery run between concurrent startup calls", async () => {
    let resolveRecovery: (outcome: string) => void = () => {};
    mocks.recoverPendingRestore.mockReturnValue(
      new Promise((resolve) => {
        resolveRecovery = resolve;
      }),
    );

    const first = recoverPendingRestoreAtStartup();
    const second = recoverPendingRestoreAtStartup();
    expect(second).toBe(first);

    resolveRecovery("completed");
    await Promise.all([first, second]);
    expect(mocks.recoverPendingRestore).toHaveBeenCalledOnce();
  });
});
