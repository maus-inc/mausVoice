import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, setAppState } from "../store";
import type { UserPreferences } from "@maus-inc/types";
import { beginLocalDataWrite } from "../utils/local-data-write-gate";
import { createDefaultPreferences, setUpdateChannel } from "./user.actions";

const { updaterMock, toastMock, invokeMock, savePreferences } = vi.hoisted(
  () => ({
    invokeMock: vi.fn(() => Promise.resolve(null)),
    savePreferences: vi.fn((preferences: UserPreferences) =>
      Promise.resolve(preferences),
    ),
    updaterMock: {
      checkForUpdate: vi.fn(),
      checkForChannelUpdate: vi.fn((...args: unknown[]) =>
        Promise.resolve(
          (updaterMock.checkForUpdate as (...callArgs: unknown[]) => unknown)(
            ...args,
          ),
        ),
      ),
      hasAvailableUpdate: vi.fn(() => false),
      closeAvailableUpdate: vi.fn(() => Promise.resolve()),
      downloadAvailableUpdate: vi.fn(
        (): Promise<
          { status: "completed"; bytesRid: number } | { status: "cancelled" }
        > => Promise.resolve({ status: "cancelled" }),
      ),
      cancelUpdateDownload: vi.fn(() => Promise.resolve(false)),
      installDownloadedUpdate: vi.fn(() => Promise.resolve()),
      closeDownloadedUpdate: vi.fn(() => Promise.resolve()),
      downloadAndOpenMacInstaller: vi.fn(() => Promise.resolve()),
      relaunchApp: vi.fn(() => Promise.resolve()),
      isReadOnlyFilesystemInstallError: vi.fn(() => false),
    },
    toastMock: { showToast: vi.fn((): Promise<void> => Promise.resolve()) },
  }),
);

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

vi.mock("@maus-inc/desktop-utils", () => updaterMock);
vi.mock("./toast.actions", async () => ({
  ...toastMock,
  runToast: (await import("../../test/helpers/toast-mock")).runToastMock,
}));
vi.mock("../repos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../repos")>()),
  getUserPreferencesRepo: () => ({
    setUserPreferences: savePreferences,
    getUserPreferences: async () => getAppState().userPrefs,
  }),
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ verbose: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}));
vi.mock("../utils/window.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/window.utils")>()),
  markSurfaceWindowForNextLaunch: vi.fn(),
}));
vi.mock("./app.actions", () => ({ showErrorSnackbar: vi.fn() }));
// Only the platform probe is stubbed; app.state pulls other env helpers in
// transitively, so the rest of the module must stay real.
vi.mock("../utils/env.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/env.utils")>()),
  getPlatform: () => "darwin",
}));
vi.mock("../i18n/intl", () => ({
  getIntl: () => ({
    formatMessage: (descriptor: { defaultMessage: string }) =>
      descriptor.defaultMessage,
  }),
}));

const {
  cancelUpdateDownload,
  checkForAppUpdates,
  closeUpdateDialog,
  installAvailableUpdate,
  installUpdateWhenSafe,
  openUpdateDialog,
} = await import("./updater.actions");

const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);

beforeEach(() => {
  vi.clearAllMocks();
  updaterMock.hasAvailableUpdate.mockReturnValue(false);
  savePreferences
    .mockReset()
    .mockImplementation((preferences) => Promise.resolve(preferences));
  resetState();
});

afterEach(() => {
  vi.clearAllMocks();
  resetState();
});

const availableUpdate = {
  currentVersion: "0.1.6",
  version: "0.1.7",
  releaseDate: "2026-08-01T00:00:00.000Z",
  releaseNotes: "Fixes the updater.",
  manualInstallerUrl: null,
  requiresManualInstall: false,
};

describe("checkForAppUpdates", () => {
  it("never writes a dismissal window on its own", async () => {
    // Regression: startup used to call dismissUpdateDialog() to mark the
    // first tick, which snoozed the dialog for three days on every launch.
    updaterMock.checkForUpdate.mockResolvedValue(null);

    await checkForAppUpdates();

    expect(getAppState().updater.dismissedUntil).toBeNull();
  });

  it("records when it last checked, whatever the outcome", async () => {
    updaterMock.checkForUpdate.mockResolvedValue(null);
    const before = Date.now();

    await checkForAppUpdates();

    const { lastCheckedAt } = getAppState().updater;
    expect(lastCheckedAt).not.toBeNull();
    expect(lastCheckedAt as number).toBeGreaterThanOrEqual(before);
  });

  it("stamps the check time even when the endpoint fails", async () => {
    updaterMock.checkForUpdate.mockRejectedValue(new Error("offline"));

    const available = await checkForAppUpdates();

    expect(available).toBe(false);
    const { status, lastCheckedAt } = getAppState().updater;
    expect(status).toBe("error");
    expect(lastCheckedAt).not.toBeNull();
  });

  it("clears the previous offer, dialog, native handle and tray badge after a failed check", async () => {
    updaterMock.checkForUpdate.mockResolvedValueOnce({
      ...availableUpdate,
      requiresManualInstall: true,
      manualInstallerUrl: "https://example.com/installer.dmg",
      manualInstallerSignatureUrl: "https://example.com/installer.dmg.sig",
    });
    await checkForAppUpdates({ userInitiated: true });
    expect(getAppState().updater.dialogOpen).toBe(true);
    expect(getAppState().updater.availableVersion).toBe("0.1.7");
    updaterMock.closeAvailableUpdate.mockClear();
    updaterMock.checkForUpdate.mockRejectedValueOnce(new Error("offline"));

    await expect(checkForAppUpdates()).resolves.toBe(false);
    expect(getAppState().updater).toMatchObject({
      status: "error",
      errorMessage: "Error: offline",
      dialogOpen: false,
      availableVersion: null,
      currentVersion: null,
      releaseDate: null,
      releaseNotes: null,
      requiresManualInstall: false,
      manualInstallerUrl: null,
      manualInstallerSignatureUrl: null,
      offeredChannel: null,
      upToDateConfirmed: false,
    });
    expect(updaterMock.closeAvailableUpdate).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenLastCalledWith("set_menu_icon", {
      variant: "default",
    });
  });

  it("does not reopen or install a cached offer while a new check owns the handle", async () => {
    const { openUpdateDialog } = await import("./updater.actions");
    updaterMock.hasAvailableUpdate.mockReturnValue(true);
    let rejectCheck!: (error: Error) => void;
    updaterMock.checkForUpdate.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectCheck = reject;
      }),
    );
    const checking = checkForAppUpdates();
    const opening = openUpdateDialog();
    await installAvailableUpdate();
    expect(getAppState().updater.dialogOpen).toBe(false);
    expect(updaterMock.downloadAvailableUpdate).not.toHaveBeenCalled();
    rejectCheck(new Error("offline"));
    await Promise.all([checking, opening]);
    expect(getAppState().updater.dialogOpen).toBe(false);
    expect(updaterMock.closeAvailableUpdate).toHaveBeenCalledOnce();
  });

  it("confirms up-to-date only for a user-initiated check", async () => {
    updaterMock.checkForUpdate.mockResolvedValue(null);

    await checkForAppUpdates();
    expect(getAppState().updater.upToDateConfirmed).toBe(false);

    await checkForAppUpdates({ userInitiated: true });
    expect(getAppState().updater.upToDateConfirmed).toBe(true);
  });

  it("clears a stale up-to-date confirmation when an update appears", async () => {
    updaterMock.checkForUpdate.mockResolvedValue(null);
    await checkForAppUpdates({ userInitiated: true });
    expect(getAppState().updater.upToDateConfirmed).toBe(true);

    updaterMock.checkForUpdate.mockResolvedValue(availableUpdate);
    const available = await checkForAppUpdates();

    expect(available).toBe(true);
    const { upToDateConfirmed, availableVersion, status } =
      getAppState().updater;
    expect(upToDateConfirmed).toBe(false);
    expect(availableVersion).toBe("0.1.7");
    expect(status).toBe("available");
  });

  it("respects an active snooze for a background check", async () => {
    updaterMock.checkForUpdate.mockResolvedValue(availableUpdate);
    setAppState((state) => {
      state.updater.dismissedUntil = Date.now() + 60_000;
      return state;
    });

    await checkForAppUpdates();

    expect(getAppState().updater.dialogOpen).toBe(false);
  });

  it("opens the dialog inside a snooze when the user asked", async () => {
    updaterMock.checkForUpdate.mockResolvedValue(availableUpdate);
    setAppState((state) => {
      state.updater.dismissedUntil = Date.now() + 60_000;
      return state;
    });

    await checkForAppUpdates({ userInitiated: true });

    expect(getAppState().updater.dialogOpen).toBe(true);
  });

  it("does not toast for a user-initiated check", async () => {
    // The Settings section already shows the result inline; a background
    // check is the only one that needs to interrupt.
    updaterMock.checkForUpdate.mockResolvedValue(availableUpdate);

    await checkForAppUpdates({ userInitiated: true });

    expect(toastMock.showToast).not.toHaveBeenCalled();
  });

  it("lights the tray badge when an update is found", async () => {
    updaterMock.checkForUpdate.mockResolvedValue(availableUpdate);

    await checkForAppUpdates();

    expect(invokeMock).toHaveBeenCalledWith("set_menu_icon", {
      variant: "update",
    });
  });

  it("clears the tray badge for a manual check that finds nothing", async () => {
    // Regression guard: the badge used to be driven only by the background
    // poll, so a manual check left a stale badge for up to six hours.
    updaterMock.checkForUpdate.mockResolvedValue(null);

    await checkForAppUpdates({ userInitiated: true });

    expect(invokeMock).toHaveBeenCalledWith("set_menu_icon", {
      variant: "default",
    });
  });

  it("survives a tray badge update that rejects", async () => {
    invokeMock.mockRejectedValueOnce(new Error("no tray"));
    updaterMock.checkForUpdate.mockResolvedValue(availableUpdate);

    await expect(checkForAppUpdates()).resolves.toBe(true);
  });

  it("coalesces concurrent checks into a single endpoint call", async () => {
    updaterMock.checkForUpdate.mockResolvedValue(availableUpdate);

    const [first, second] = await Promise.all([
      checkForAppUpdates(),
      checkForAppUpdates(),
    ]);

    expect(updaterMock.checkForUpdate).toHaveBeenCalledTimes(1);
    expect(first).toBe(true);
    expect(second).toBe(true);
  });

  it("honors a user-initiated caller that joins a pending background check", async () => {
    // Regression: a manual "Check now" that joined an in-flight background
    // check was treated as background itself, so an available update inside a
    // snooze never opened the dialog. The shared result must use the combined
    // intent of every caller.
    let resolveCheck: ((value: typeof availableUpdate) => void) | undefined;
    updaterMock.checkForUpdate.mockReturnValue(
      new Promise((resolve) => {
        resolveCheck = resolve;
      }),
    );
    setAppState((state) => {
      state.updater.dismissedUntil = Date.now() + 60_000;
      return state;
    });

    const background = checkForAppUpdates();
    const manual = checkForAppUpdates({ userInitiated: true });

    // Let both callers settle against the shared endpoint promise. The executor
    // above assigned `resolveCheck`, so it is set by the time `checkForAppUpdates`
    // has called the mock.
    if (!resolveCheck) throw new Error("checkForUpdate was never called");
    resolveCheck(availableUpdate);
    await Promise.all([background, manual]);

    expect(updaterMock.checkForUpdate).toHaveBeenCalledTimes(1);
    expect(getAppState().updater.dialogOpen).toBe(true);
    expect(toastMock.showToast).not.toHaveBeenCalled();
  });
});

describe("checkForAppUpdates update channel", () => {
  it("checks stable by default and clears the channel badge", async () => {
    updaterMock.checkForUpdate.mockResolvedValue(null);

    await checkForAppUpdates();

    expect(updaterMock.checkForChannelUpdate).toHaveBeenCalledWith(
      "darwin",
      "stable",
    );
    expect(getAppState().updater.offeredChannel).toBeNull();
  });

  it("checks beta and badges it when beta is preferred", async () => {
    setAppState((state) => {
      state.userPrefs = {
        ...createDefaultPreferences(),
        updateChannel: "beta",
      };
      return state;
    });
    updaterMock.checkForUpdate.mockResolvedValue(availableUpdate);

    await checkForAppUpdates({ userInitiated: true });

    expect(updaterMock.checkForChannelUpdate).toHaveBeenCalledWith(
      "darwin",
      "beta",
    );
    expect(getAppState().updater.offeredChannel).toBe("beta");
    expect(getAppState().updater.availableVersion).toBe("0.1.7");
  });
});

const seedBeta = () =>
  setAppState((state) => ({
    ...state,
    userPrefs: { ...createDefaultPreferences(), updateChannel: "beta" },
  }));

describe("channel changes invalidate updater ownership", () => {
  it("releases an offered beta and checks stable after saving the preference", async () => {
    seedBeta();
    updaterMock.checkForUpdate.mockResolvedValueOnce(availableUpdate);
    await checkForAppUpdates();
    updaterMock.checkForUpdate.mockResolvedValueOnce(null);
    await setUpdateChannel("stable");
    expect(updaterMock.closeAvailableUpdate).toHaveBeenCalledOnce();
    expect(updaterMock.checkForChannelUpdate).toHaveBeenLastCalledWith(
      "darwin",
      "stable",
    );
    expect(getAppState().updater).toMatchObject({
      availableVersion: null,
      offeredChannel: null,
      dialogOpen: false,
    });
    expect(invokeMock).toHaveBeenLastCalledWith("set_menu_icon", {
      variant: "default",
    });
  });
  it.each([false, true])(
    "ignores a late beta check result/error and rechecks the newly saved channel (error=%s)",
    async (reject) => {
      seedBeta();
      let finish!: (value: typeof availableUpdate) => void;
      let fail!: (error: Error) => void;
      updaterMock.checkForUpdate.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
      );
      const previous = checkForAppUpdates();
      updaterMock.checkForUpdate.mockResolvedValueOnce({
        ...availableUpdate,
        version: "0.1.8",
      });
      const change = setUpdateChannel("stable");
      try {
        await vi.waitFor(() =>
          expect(getAppState().userPrefs?.updateChannel).toBe("stable"),
        );
      } finally {
        if (reject) fail(new Error("obsolete beta check failure"));
        else finish(availableUpdate);
      }
      const [oldResult] = await Promise.all([previous, change]);
      expect(oldResult).toBe(false);
      expect(updaterMock.checkForChannelUpdate).toHaveBeenLastCalledWith(
        "darwin",
        "stable",
      );
      expect(getAppState().updater).toMatchObject({
        status: "available",
        availableVersion: "0.1.8",
        offeredChannel: "stable",
        errorMessage: null,
      });
    },
  );
  it("does not discard an offer or switch endpoints when saving the channel fails", async () => {
    seedBeta();
    updaterMock.checkForUpdate.mockResolvedValueOnce(availableUpdate);
    await checkForAppUpdates();
    const failure = new Error("preference write failed");
    savePreferences.mockRejectedValueOnce(failure);
    await expect(setUpdateChannel("stable")).rejects.toBe(failure);
    expect(getAppState().updater.offeredChannel).toBe("beta");
    expect(updaterMock.closeAvailableUpdate).not.toHaveBeenCalled();
    expect(updaterMock.checkForChannelUpdate).toHaveBeenCalledOnce();
  });
  it("refuses to install a retained offer from a different channel", async () => {
    seedBeta();
    updaterMock.checkForUpdate.mockResolvedValueOnce(availableUpdate);
    await checkForAppUpdates();
    setAppState((state) => ({
      ...state,
      userPrefs: createDefaultPreferences(),
    }));
    updaterMock.hasAvailableUpdate.mockReturnValue(true);
    updaterMock.checkForUpdate.mockResolvedValueOnce(null);
    await installAvailableUpdate();
    expect(updaterMock.downloadAvailableUpdate).not.toHaveBeenCalled();
    expect(updaterMock.checkForChannelUpdate).toHaveBeenLastCalledWith(
      "darwin",
      "stable",
    );
    expect(getAppState().updater.availableVersion).toBeNull();
  });
  it("does not close the handle of an installation already in progress", async () => {
    seedBeta();
    setAppState((state) => ({
      ...state,
      updater: {
        ...state.updater,
        status: "downloading",
        offeredChannel: "beta",
      },
    }));
    await setUpdateChannel("stable");
    expect(updaterMock.closeAvailableUpdate).not.toHaveBeenCalled();
    expect(updaterMock.checkForChannelUpdate).not.toHaveBeenCalled();
    expect(getAppState().updater.status).toBe("downloading");
  });
});

describe("persistent update lifecycle", () => {
  const seedOffer = async () => {
    updaterMock.checkForUpdate.mockResolvedValueOnce(availableUpdate);
    await checkForAppUpdates();
    updaterMock.hasAvailableUpdate.mockReturnValue(true);
    expect(getAppState().updater.status).toBe("available");
  };

  it("snoozes an unanswered offer when the dialog closes", async () => {
    await seedOffer();
    setAppState((state) => ({
      ...state,
      updater: { ...state.updater, dialogOpen: true },
    }));

    closeUpdateDialog();

    const { dialogOpen, dismissedUntil, status } = getAppState().updater;
    expect(dialogOpen).toBe(false);
    expect(dismissedUntil).not.toBeNull();
    expect(status).toBe("available");
  });

  it("reopens a failure with its detail intact", async () => {
    await seedOffer();
    setAppState((state) => ({
      ...state,
      updater: {
        ...state.updater,
        dialogOpen: false,
        status: "error",
        errorMessage: "signature verification failed",
      },
    }));

    await openUpdateDialog();

    const { dialogOpen, status, errorMessage } = getAppState().updater;
    expect(dialogOpen).toBe(true);
    expect(status).toBe("error");
    // The control is the only way back to the explanation; clearing it here
    // left the dialog saying that something had failed and nothing more.
    expect(errorMessage).toBe("signature verification failed");
  });

  it("reopens the restart status once an install has released the offer", async () => {
    await seedOffer();
    updaterMock.hasAvailableUpdate.mockReturnValue(false);
    setAppState((state) => ({
      ...state,
      updater: {
        ...state.updater,
        dialogOpen: false,
        status: "installing",
        relaunchPending: true,
      },
    }));
    updaterMock.checkForUpdate.mockClear();

    await openUpdateDialog();

    expect(getAppState().updater.dialogOpen).toBe(true);
    expect(updaterMock.checkForUpdate).not.toHaveBeenCalled();
  });

  it("keeps the restart explanation when the control reopens after a failed relaunch", async () => {
    updaterMock.hasAvailableUpdate.mockReturnValue(false);
    setAppState((state) => ({
      ...state,
      updater: {
        ...state.updater,
        dialogOpen: false,
        status: "error",
        errorMessage: "Restart mausVoice to finish the update.",
      },
    }));
    updaterMock.checkForUpdate.mockClear();

    await openUpdateDialog();

    const { dialogOpen, errorMessage } = getAppState().updater;
    expect(dialogOpen).toBe(true);
    expect(errorMessage).toBe("Restart mausVoice to finish the update.");
    expect(updaterMock.checkForUpdate).not.toHaveBeenCalled();
  });

  it("holds the relaunch while a local-data write lease is open", async () => {
    await seedOffer();
    setAppState((state) => ({
      ...state,
      updater: {
        ...state.updater,
        status: "installing",
        relaunchPending: true,
      },
    }));
    const lease = beginLocalDataWrite();
    expect(lease).not.toBeNull();

    const installing = installUpdateWhenSafe();
    await Promise.resolve();
    expect(updaterMock.relaunchApp).not.toHaveBeenCalled();

    lease?.();
    await installing;
    expect(updaterMock.relaunchApp).toHaveBeenCalledOnce();
  });

  it("relaunches once when several safe checks queue behind the same lease", async () => {
    await seedOffer();
    setAppState((state) => ({
      ...state,
      updater: {
        ...state.updater,
        status: "installing",
        relaunchPending: true,
      },
    }));
    const lease = beginLocalDataWrite();

    const first = installUpdateWhenSafe();
    const second = installUpdateWhenSafe();
    lease?.();
    await Promise.all([first, second]);

    expect(updaterMock.relaunchApp).toHaveBeenCalledOnce();
  });

  it("hides the dialog without snoozing once a download has started", async () => {
    await seedOffer();
    setAppState((state) => ({
      ...state,
      updater: { ...state.updater, dialogOpen: true },
    }));
    let finish!: (value: { status: "completed"; bytesRid: number }) => void;
    updaterMock.downloadAvailableUpdate.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );

    const download = installAvailableUpdate();
    await vi.waitFor(() =>
      expect(getAppState().updater.status).toBe("downloading"),
    );

    closeUpdateDialog();

    const { dialogOpen, dismissedUntil } = getAppState().updater;
    expect(dialogOpen).toBe(false);
    // Snoozing here would silence the only surface advertising a transfer
    // that is still running.
    expect(dismissedUntil).toBeNull();

    finish({ status: "completed", bytesRid: 4 });
    await download;
  });

  it("downloads first and installs once the app is idle", async () => {
    await seedOffer();
    updaterMock.downloadAvailableUpdate.mockResolvedValueOnce({
      status: "completed",
      bytesRid: 5,
    });

    await installAvailableUpdate();

    expect(updaterMock.downloadAvailableUpdate).toHaveBeenCalledOnce();
    expect(updaterMock.installDownloadedUpdate).toHaveBeenCalledWith(5);
    expect(updaterMock.relaunchApp).toHaveBeenCalled();
  });

  it("holds the install while a take is running and finishes it afterwards", async () => {
    await seedOffer();
    setAppState((state) => ({ ...state, activeRecordingMode: "dictate" }));
    updaterMock.downloadAvailableUpdate.mockResolvedValueOnce({
      status: "completed",
      bytesRid: 6,
    });

    await installAvailableUpdate();

    expect(getAppState().updater.status).toBe("awaitingInstall");
    expect(updaterMock.installDownloadedUpdate).not.toHaveBeenCalled();

    setAppState((state) => ({ ...state, activeRecordingMode: null }));
    await installUpdateWhenSafe();

    expect(updaterMock.installDownloadedUpdate).toHaveBeenCalledWith(6);
    expect(updaterMock.relaunchApp).toHaveBeenCalled();
  });

  it("does not install while the app is still unsafe", async () => {
    await seedOffer();
    setAppState((state) => ({ ...state, activeRecordingMode: "dictate" }));
    updaterMock.downloadAvailableUpdate.mockResolvedValueOnce({
      status: "completed",
      bytesRid: 7,
    });

    await installAvailableUpdate();
    await installUpdateWhenSafe();

    expect(getAppState().updater.status).toBe("awaitingInstall");
    expect(updaterMock.installDownloadedUpdate).not.toHaveBeenCalled();
  });

  it("stops a transfer on request and keeps the offer for a retry", async () => {
    await seedOffer();
    let finish!: (value: { status: "cancelled" }) => void;
    updaterMock.downloadAvailableUpdate.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    updaterMock.cancelUpdateDownload.mockResolvedValueOnce(true);

    const download = installAvailableUpdate();
    await vi.waitFor(() =>
      expect(getAppState().updater.status).toBe("downloading"),
    );

    await cancelUpdateDownload();
    expect(updaterMock.cancelUpdateDownload).toHaveBeenCalledWith(
      expect.any(Number),
    );

    finish({ status: "cancelled" });
    await download;

    const { status, bytesRid, errorMessage } = getAppState().updater;
    expect(status).toBe("cancelled");
    expect(bytesRid).toBeNull();
    // A cancel is a decision, not a failure: no error surface, no snackbar.
    expect(errorMessage).toBeNull();
    expect(updaterMock.closeAvailableUpdate).not.toHaveBeenCalled();
  });

  it("releases a package whose cancel arrived after the last chunk", async () => {
    await seedOffer();
    updaterMock.cancelUpdateDownload.mockResolvedValueOnce(true);
    updaterMock.downloadAvailableUpdate.mockImplementationOnce(async () => {
      await cancelUpdateDownload();
      return { status: "completed", bytesRid: 8 };
    });

    await installAvailableUpdate();

    expect(updaterMock.closeDownloadedUpdate).toHaveBeenCalledWith(8);
    expect(getAppState().updater.status).toBe("cancelled");
    expect(updaterMock.installDownloadedUpdate).not.toHaveBeenCalled();
  });

  it("joins a download already running instead of starting a second one", async () => {
    await seedOffer();
    let finish!: (value: { status: "completed"; bytesRid: number }) => void;
    updaterMock.downloadAvailableUpdate.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );

    const first = installAvailableUpdate();
    await vi.waitFor(() =>
      expect(getAppState().updater.status).toBe("downloading"),
    );
    const second = installAvailableUpdate();
    finish({ status: "completed", bytesRid: 9 });
    await Promise.all([first, second]);

    expect(updaterMock.downloadAvailableUpdate).toHaveBeenCalledOnce();
  });

  it("records cancel intent before asking the native side", async () => {
    await seedOffer();
    let finish!: (value: { status: "completed"; bytesRid: number }) => void;
    updaterMock.downloadAvailableUpdate.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    // The native side refuses because the transfer has not registered yet.
    updaterMock.cancelUpdateDownload.mockResolvedValueOnce(false);

    const download = installAvailableUpdate();
    await vi.waitFor(() =>
      expect(getAppState().updater.status).toBe("downloading"),
    );

    await cancelUpdateDownload();

    expect(getAppState().updater.cancelRequested).toBe(true);

    finish({ status: "completed", bytesRid: 11 });
    await download;

    // The intent stands even though the acknowledgement said no, so the
    // package that arrived afterwards is released instead of installed.
    expect(updaterMock.closeDownloadedUpdate).toHaveBeenCalledWith(11);
    expect(getAppState().updater.status).toBe("cancelled");
    expect(updaterMock.installDownloadedUpdate).not.toHaveBeenCalled();
  });

  it("waits for a take that started during the install before relaunching", async () => {
    await seedOffer();
    updaterMock.downloadAvailableUpdate.mockResolvedValueOnce({
      status: "completed",
      bytesRid: 12,
    });
    // The installer runs for long enough for a take to start under it.
    updaterMock.installDownloadedUpdate.mockImplementationOnce(() => {
      setAppState((state) => ({ ...state, activeRecordingMode: "dictate" }));
      return Promise.resolve();
    });

    await installAvailableUpdate();

    expect(updaterMock.relaunchApp).not.toHaveBeenCalled();
    expect(getAppState().updater.relaunchPending).toBe(true);

    setAppState((state) => ({ ...state, activeRecordingMode: null }));
    await installUpdateWhenSafe();

    expect(updaterMock.relaunchApp).toHaveBeenCalledOnce();
  });

  it("clears the busy state and asks for a manual restart when the relaunch fails", async () => {
    await seedOffer();
    updaterMock.downloadAvailableUpdate.mockResolvedValueOnce({
      status: "completed",
      bytesRid: 13,
    });
    updaterMock.relaunchApp.mockRejectedValueOnce(
      new Error("relaunch refused"),
    );

    await installAvailableUpdate();

    const { status, relaunchPending, dialogOpen, errorMessage } =
      getAppState().updater;
    // The bundle is installed, so the app is not busy with an update any more:
    // staying in `installing` would block every later check.
    expect(status).toBe("error");
    expect(relaunchPending).toBe(false);
    expect(dialogOpen).toBe(true);
    expect(errorMessage).toContain("Restart mausVoice");
  });

  it("keeps the failure and the offer when the install step fails", async () => {
    await seedOffer();
    updaterMock.downloadAvailableUpdate.mockResolvedValueOnce({
      status: "completed",
      bytesRid: 10,
    });
    updaterMock.installDownloadedUpdate.mockRejectedValueOnce(
      new Error("installer refused the package"),
    );

    await installAvailableUpdate();

    const { status, errorMessage, bytesRid } = getAppState().updater;
    expect(status).toBe("error");
    expect(errorMessage).toContain("installer refused the package");
    expect(bytesRid).toBeNull();
    expect(updaterMock.closeDownloadedUpdate).toHaveBeenCalledWith(10);
    expect(updaterMock.relaunchApp).not.toHaveBeenCalled();
  });
});
