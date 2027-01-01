import {
  cancelUpdateDownload as pkgCancelUpdateDownload,
  checkForChannelUpdate,
  checkForUpdate,
  closeAvailableUpdate,
  closeDownloadedUpdate as pkgCloseDownloadedUpdate,
  downloadAndOpenMacInstaller,
  downloadAvailableUpdate as pkgDownloadAvailableUpdate,
  hasAvailableUpdate,
  installDownloadedUpdate as pkgInstallDownloadedUpdate,
  isReadOnlyFilesystemInstallError,
  relaunchApp,
} from "@maus-inc/desktop-utils";
import { invoke } from "@tauri-apps/api/core";
import { getIntl } from "../i18n/intl";
import {
  INITIAL_UPDATER_STATE,
  isUpdateOperationActive,
  type UpdaterState,
} from "../state/updater.state";
import { getAppState, produceAppState } from "../store";
import { getPlatform } from "../utils/env.utils";
import { daysToMilliseconds } from "../utils/time.utils";
import { isSafeToRestartApp } from "../utils/updater-readiness";
import { getMyUserPreferences } from "../utils/user.utils";
import { markSurfaceWindowForNextLaunch } from "../utils/window.utils";
import { showErrorSnackbar } from "./app.actions";
import { showToast } from "./toast.actions";

let checkingPromise: Promise<boolean> | null = null;
let checkGeneration = 0;
const preferredChannel = () =>
  getMyUserPreferences(getAppState())?.updateChannel === "beta"
    ? "beta"
    : "stable";
// Coalesces user-initiated intent across concurrent callers: a manual check
// that joins an in-flight background check must still open the dialog and
// report its result, rather than being treated as another background check.
let checkingUserInitiated = false;
let downloadPromise: Promise<void> | null = null;
/**
 * Identifies the live transfer. The native side emits progress per chunk with
 * this id, so a late event from an abandoned attempt cannot move the bar of the
 * attempt that replaced it.
 */
let downloadOperation = 0;
let activeOperation: number | null = null;
let cancelRequested = false;

/**
 * How often download progress may reach the store. The native side reports one
 * event per network chunk, which on a fast connection is thousands per second;
 * writing each one re-renders the sidebar, the dialog and the settings row.
 * The final values are written unconditionally when the transfer settles, so
 * the displayed total is exact even when the last chunk is throttled.
 */
const PROGRESS_FLUSH_MS = 100;

/**
 * Keeps the tray badge in step with the check result. Owned by the action
 * rather than the caller so a manual check updates the badge too, instead of
 * leaving it stale until the next background poll.
 */
const syncMenuIcon = (updateAvailable: boolean): void => {
  invoke("set_menu_icon", {
    variant: updateAvailable ? "update" : "default",
  }).catch((error: unknown) => {
    console.error("Failed to update the tray icon", error);
  });
};

const clearedCheckState = (updater: UpdaterState): UpdaterState => ({
  ...INITIAL_UPDATER_STATE,
  dismissedUntil: updater.dismissedUntil,
  lastCheckedAt: Date.now(),
});

/**
 * A check, a channel change, or a second install must not run while the updater
 * owns a transfer or an accepted offer: the first would release the native
 * handle or the verified package, the second would restart authorised work.
 */
const isBusy = () => isUpdateOperationActive(getAppState().updater.status);

/**
 * Checks the updater endpoint. Pass `{ userInitiated: true }` for a check the
 * user asked for: it reports an explicit "up to date" result and bypasses the
 * dismissal window, so the dialog opens even inside a snooze.
 */
export const checkForAppUpdates = async (
  options: { userInitiated?: boolean } = {},
): Promise<boolean> => {
  const { userInitiated = false } = options;

  if (isBusy()) {
    return false;
  }

  if (checkingPromise) {
    // Accumulate manual intent so a user click that joins an in-flight
    // background check still opens the dialog and reports the result.
    checkingUserInitiated = checkingUserInitiated || userInitiated;
    return checkingPromise;
  }

  checkingUserInitiated = checkingUserInitiated || userInitiated;
  const generation = checkGeneration;
  const platform = getPlatform();

  const run = async (): Promise<boolean> => {
    produceAppState((draft) => {
      draft.updater.status = "checking";
      draft.updater.errorMessage = null;
      draft.updater.manualInstallerUrl = null;
      draft.updater.manualInstallerSignatureUrl = null;
      draft.updater.downloadProgress = null;
      draft.updater.downloadedBytes = null;
      draft.updater.totalBytes = null;
      draft.updater.upToDateConfirmed = false;
    });

    let update: Awaited<ReturnType<typeof checkForUpdate>>;
    const updateChannel = preferredChannel();
    try {
      update = await checkForChannelUpdate(platform, updateChannel);
    } catch (error) {
      if (generation !== checkGeneration) return false;
      console.error("Failed to check for updates", error);
      produceAppState((draft) => {
        draft.updater = {
          ...clearedCheckState(draft.updater),
          status: "error",
          errorMessage: String(error),
        };
      });
      syncMenuIcon(false);
      await closeAvailableUpdate();
      return false;
    }

    if (generation !== checkGeneration) return false;

    if (!update) {
      produceAppState((draft) => {
        draft.updater = {
          ...clearedCheckState(draft.updater),
          upToDateConfirmed: checkingUserInitiated,
        };
      });
      syncMenuIcon(false);
      return false;
    }

    const state = getAppState();
    const { dialogOpen, dismissedUntil } = state.updater;
    const ignoreUpdateDialog =
      getMyUserPreferences(state)?.ignoreUpdateDialog ?? false;
    // A user-initiated check is itself the request to see the dialog, so it
    // ignores both the snooze window and the auto-show preference.
    const shouldAutoShowDialog =
      !dialogOpen &&
      (checkingUserInitiated ||
        (!ignoreUpdateDialog &&
          (!dismissedUntil || Date.now() >= dismissedUntil)));

    produceAppState((draft) => {
      draft.updater.status = "available";
      draft.updater.currentVersion = update.currentVersion;
      draft.updater.availableVersion = update.version;
      draft.updater.releaseDate = update.releaseDate;
      draft.updater.releaseNotes = update.releaseNotes;
      draft.updater.manualInstallerUrl = update.manualInstallerUrl;
      draft.updater.manualInstallerSignatureUrl =
        update.manualInstallerSignatureUrl;
      draft.updater.requiresManualInstall = update.requiresManualInstall;
      draft.updater.errorMessage = null;
      draft.updater.downloadProgress = null;
      draft.updater.downloadedBytes = null;
      draft.updater.totalBytes = null;
      draft.updater.bytesRid = null;
      draft.updater.lastCheckedAt = Date.now();
      draft.updater.upToDateConfirmed = false;
      draft.updater.offeredChannel = updateChannel;
      if (shouldAutoShowDialog) {
        draft.updater.dialogOpen = true;
      }
    });

    syncMenuIcon(true);

    // It's hard to see the update menu icon on Windows, so show a
    // toast notification when an update is available. On macOS, the menu icon
    // is more visible and users are more accustomed to checking there for
    // updates, so we can skip the toast.
    if (
      shouldAutoShowDialog &&
      !checkingUserInitiated &&
      platform !== "darwin"
    ) {
      const intl = getIntl();
      await showToast({
        message: intl.formatMessage(
          {
            defaultMessage: "Version {version} is ready to install",
          },
          { version: update.version },
        ),
        toastType: "info",
        action: "surface_window",
        duration: 8_000,
      });
    }

    return true;
  };

  checkingPromise = run();

  try {
    return await checkingPromise;
  } finally {
    checkingPromise = null;
    // Carry a manual request across an invalidated check into its replacement.
    if (generation === checkGeneration) checkingUserInitiated = false;
  }
};

/** Invalidate the UI immediately, then retire the old channel's resource before rechecking. */
export const refreshUpdatesForChannelChange = async (): Promise<void> => {
  // An installation already owns its handle; changing a preference must not
  // close it halfway through download/install. Settings disables this case.
  if (isBusy()) return;
  const generation = ++checkGeneration;
  const previousCheck = checkingPromise;
  produceAppState((draft) => {
    draft.updater = clearedCheckState(draft.updater);
  });
  syncMenuIcon(false);
  // Serializing retirement with the old check prevents a late native result
  // from repopulating the resource slot after we have closed it.
  if (previousCheck) await previousCheck;
  if (generation !== checkGeneration) return;
  await closeAvailableUpdate();
  if (generation !== checkGeneration) return;
  await checkForAppUpdates();
};

const offerMatchesChannel = () =>
  getAppState().updater.offeredChannel === preferredChannel();

export const openUpdateDialog = async (): Promise<void> => {
  if (!checkingPromise && offerMatchesChannel() && hasAvailableUpdate()) {
    produceAppState((draft) => {
      draft.updater.dialogOpen = true;
      // A failure keeps its detail. Opening the control after a failed
      // download or install is the only way to read what went wrong, so
      // clearing it here left the dialog stating that something had failed and
      // nothing else.
      if (draft.updater.status !== "error") {
        draft.updater.errorMessage = null;
      }
    });
    return;
  }

  await checkForAppUpdates({ userInitiated: true });
};

const THREE_DAYS_MS = daysToMilliseconds(3);

export const dismissUpdateDialog = (duration = THREE_DAYS_MS): void => {
  produceAppState((draft) => {
    draft.updater.dialogOpen = false;
    draft.updater.dismissedUntil = Date.now() + duration;
  });
};

/**
 * The dialog's close affordance.
 *
 * An unanswered offer is snoozed so the automatic prompt does not return on the
 * next launch. Anything else — a transfer in progress, a package waiting to
 * install, a failure — is only hidden: the user asked to get the window out of
 * the way, not to stop the update, and the sidebar keeps showing it. Snoozing
 * here instead would leave a download running with nothing on screen
 * advertising it.
 */
export const closeUpdateDialog = (): void => {
  const { status } = getAppState().updater;
  if (status === "available" || status === "cancelled") {
    dismissUpdateDialog();
    return;
  }
  produceAppState((draft) => {
    draft.updater.dialogOpen = false;
  });
};

const installViaManualMacInstaller = async (): Promise<boolean> => {
  const { manualInstallerUrl, manualInstallerSignatureUrl } =
    getAppState().updater;
  if (!manualInstallerUrl || !manualInstallerSignatureUrl) {
    showErrorSnackbar("No installer package available for this version.");
    return false;
  }

  produceAppState((draft) => {
    draft.updater.status = "downloading";
    draft.updater.errorMessage = null;
    draft.updater.dialogOpen = true;
    draft.updater.downloadProgress = null;
    draft.updater.downloadedBytes = null;
    draft.updater.totalBytes = null;
  });

  try {
    await downloadAndOpenMacInstaller(
      manualInstallerUrl,
      manualInstallerSignatureUrl,
    );
  } catch (error) {
    console.error(
      "Failed to download or open the manual macOS installer",
      error,
    );
    produceAppState((draft) => {
      draft.updater.status = "error";
      draft.updater.errorMessage = String(error);
      draft.updater.dialogOpen = true;
      draft.updater.downloadProgress = null;
      draft.updater.downloadedBytes = null;
      draft.updater.totalBytes = null;
    });
    showErrorSnackbar("Failed to download the installer. Please try again.");
    return false;
  }

  produceAppState((draft) => {
    draft.updater.status = "installing";
  });

  return true;
};

const downloadProgressRatio = (
  downloadedBytes: number,
  totalBytes: number | null,
): number | null =>
  totalBytes != null && totalBytes > 0
    ? Math.max(0, Math.min(1, downloadedBytes / totalBytes))
    : null;

const downloadViaBuiltInUpdater = async (): Promise<boolean> => {
  const operation = ++downloadOperation;
  activeOperation = operation;
  cancelRequested = false;

  produceAppState((draft) => {
    draft.updater.status = "downloading";
    draft.updater.errorMessage = null;
    draft.updater.dialogOpen = true;
    draft.updater.bytesRid = null;
    draft.updater.downloadedBytes = 0;
    draft.updater.totalBytes = null;
    draft.updater.downloadProgress = null;
  });

  let latestBytes = 0;
  let latestTotal: number | null = null;
  let lastFlush = 0;

  const flush = (force: boolean): void => {
    const now = Date.now();
    if (!force && now - lastFlush < PROGRESS_FLUSH_MS) return;
    lastFlush = now;
    const downloadedBytes = latestBytes;
    const totalBytes = latestTotal;
    produceAppState((draft) => {
      draft.updater.downloadedBytes = downloadedBytes;
      draft.updater.totalBytes = totalBytes;
      draft.updater.downloadProgress = downloadProgressRatio(
        downloadedBytes,
        totalBytes,
      );
    });
  };

  try {
    const result = await pkgDownloadAvailableUpdate(operation, {
      onProgress: (downloadedBytes, totalBytes) => {
        latestBytes = downloadedBytes;
        latestTotal = totalBytes;
        flush(false);
      },
    });
    flush(true);

    // A cancel that lands after the last chunk still resolves as a completed
    // transfer. Honour the user's intent and release what will not be
    // installed, rather than leaving a verified package pinned in memory.
    const cancelled = result.status === "cancelled" || cancelRequested;
    if (result.status === "completed" && cancelRequested) {
      await pkgCloseDownloadedUpdate(result.bytesRid);
    }

    if (cancelled) {
      produceAppState((draft) => {
        draft.updater.status = "cancelled";
        draft.updater.bytesRid = null;
        draft.updater.downloadedBytes = null;
        draft.updater.totalBytes = null;
        draft.updater.downloadProgress = null;
      });
      return false;
    }

    produceAppState((draft) => {
      draft.updater.status = "awaitingInstall";
      draft.updater.bytesRid = result.bytesRid;
      draft.updater.downloadedBytes = latestTotal ?? latestBytes;
      draft.updater.totalBytes = latestTotal;
      draft.updater.downloadProgress = 1;
    });
    return true;
  } catch (error) {
    if (cancelRequested) {
      produceAppState((draft) => {
        draft.updater.status = "cancelled";
        draft.updater.bytesRid = null;
        draft.updater.downloadedBytes = null;
        draft.updater.totalBytes = null;
        draft.updater.downloadProgress = null;
      });
      return false;
    }

    console.error("Failed to download update", error);
    produceAppState((draft) => {
      draft.updater.status = "error";
      draft.updater.errorMessage = String(error);
      draft.updater.dialogOpen = true;
      draft.updater.bytesRid = null;
      draft.updater.downloadProgress = null;
      draft.updater.downloadedBytes = null;
      draft.updater.totalBytes = null;
    });
    showErrorSnackbar("Failed to download update. Please try again.");
    return false;
  } finally {
    activeOperation = null;
    cancelRequested = false;
  }
};

/**
 * Hands the verified package to the platform installer.
 *
 * Reached only from `installUpdateWhenSafe`, so the app has already established
 * that nothing is mid-flight. On success the bundle is replaced and the process
 * relaunches; the promise rarely settles.
 */
const installDownloadedPackage = async (): Promise<void> => {
  const { bytesRid } = getAppState().updater;
  if (bytesRid === null) return;

  produceAppState((draft) => {
    draft.updater.status = "installing";
    draft.updater.errorMessage = null;
  });

  try {
    await pkgInstallDownloadedUpdate(bytesRid);
  } catch (error) {
    const errorMessage = String(error);
    console.error("Failed to install the downloaded update", error);
    await pkgCloseDownloadedUpdate(bytesRid);

    const shouldUseManualInstaller =
      getPlatform() === "darwin" &&
      isReadOnlyFilesystemInstallError(errorMessage);
    if (shouldUseManualInstaller) {
      produceAppState((draft) => {
        draft.updater.bytesRid = null;
        draft.updater.requiresManualInstall = true;
      });
      await installViaManualMacInstaller();
      return;
    }

    produceAppState((draft) => {
      draft.updater.status = "error";
      draft.updater.errorMessage = errorMessage;
      draft.updater.dialogOpen = true;
      draft.updater.bytesRid = null;
      draft.updater.downloadProgress = null;
      draft.updater.downloadedBytes = null;
      draft.updater.totalBytes = null;
    });
    showErrorSnackbar("Failed to install update. Please try again.");
    return;
  }

  markSurfaceWindowForNextLaunch();
  await closeAvailableUpdate();
  try {
    await relaunchApp();
  } catch (error) {
    console.error("Failed to relaunch after update", error);
  }
};

/**
 * Installs the downloaded package as soon as the app may quit.
 *
 * Called after a download finishes and again whenever the app's activity
 * changes, so an update accepted mid-dictation installs when the take ends
 * instead of restarting the app under the user.
 */
export const installUpdateWhenSafe = async (): Promise<void> => {
  const state = getAppState();
  if (state.updater.status !== "awaitingInstall") return;
  if (!isSafeToRestartApp(state)) return;
  await installDownloadedPackage();
};

/**
 * Starts the Download & Install operation for the retained offer.
 *
 * Single-flight: repeated clicks join the running attempt. The package is
 * downloaded and verified first and installed only once the app is idle, so
 * the button never restarts the app mid-dictation.
 */
export const installAvailableUpdate = async (): Promise<void> => {
  if (downloadPromise) {
    return downloadPromise;
  }

  if (checkingPromise) {
    return;
  }

  if (!hasAvailableUpdate()) {
    // Nothing retained: the offer was released or never made. Re-check rather
    // than leaving the control inert.
    await checkForAppUpdates({ userInitiated: true });
    return;
  }

  if (!offerMatchesChannel()) {
    await refreshUpdatesForChannelChange();
    return; // A new offer needs a new explicit install decision.
  }

  const { status, requiresManualInstall } = getAppState().updater;
  if (status === "installing") {
    return;
  }
  if (status === "awaitingInstall") {
    await installUpdateWhenSafe();
    return;
  }

  const run = async (): Promise<void> => {
    const succeeded = requiresManualInstall
      ? await installViaManualMacInstaller()
      : await downloadViaBuiltInUpdater();

    if (!succeeded) {
      return;
    }

    if (requiresManualInstall) {
      // The manual macOS installer replaces the app externally; no relaunch
      // is needed here. Just release the stored update handle.
      await closeAvailableUpdate();
      return;
    }

    await installUpdateWhenSafe();
  };

  downloadPromise = run().finally(() => {
    downloadPromise = null;
  });

  await downloadPromise;
};

/**
 * Abandons the running transfer.
 *
 * The state moves to `cancelled` when the download call settles, not here, so
 * the control cannot claim the transfer stopped before it has. The retained
 * offer survives, so the same dialog can retry without a new check.
 */
export const cancelUpdateDownload = async (): Promise<void> => {
  const operation = activeOperation;
  if (operation === null) return;

  try {
    const signalled = await pkgCancelUpdateDownload(operation);
    if (signalled) {
      cancelRequested = true;
    }
  } catch (error) {
    console.error("Failed to cancel the update download", error);
  }
};

/** Retries a failed or cancelled attempt against the retained offer. */
export const retryAvailableUpdate = async (): Promise<void> => {
  await installAvailableUpdate();
};
