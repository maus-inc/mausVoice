import type { NativeSetupResult } from "@maus-inc/desktop-native-apis";
import { getUserPreferencesRepo } from "../repos";
import type { AppState } from "../state/app.state";
import { getAppState, produceAppState } from "../store";
import { getLogger } from "../utils/log.utils";
import type { Platform } from "../utils/platform.utils";
import { setUserPreferences } from "../utils/user.utils";
import { surfaceMainWindow } from "../utils/window.utils";
import { quitApp, requestAdminRelaunch } from "./native.actions";

/** Single write-site for releasing the startup elevation gate. */
const applyElevationStartupGateRelease = (draft: AppState): void => {
  draft.settings.elevationStartupPending = false;
};

/** Clear the pre-flight gate so auth / dashboard init can proceed. */
export const releaseElevationStartupGate = (): void => {
  produceAppState(applyElevationStartupGateRelease);
};

/**
 * "Launch normally" after a declined UAC prompt: close the helper dialog
 * and release the gate in one store update so the two cannot drift.
 */
export const launchNormallyAfterElevationDecline = (): void => {
  produceAppState((draft) => {
    draft.settings.elevationDeclinedDialogOpen = false;
    applyElevationStartupGateRelease(draft);
  });
};

/**
 * Open the helper dialog for a UAC prompt the user dismissed.
 *
 * The decision belongs here rather than inside `requestAdminRelaunch` because
 * only this pre-flight knows whether the result is still wanted. A relaunch
 * that settles after the watchdog has already released the gate and let the app
 * start unelevated; opening the decline dialog for it then would strand the
 * user in a dialog about a prompt they answered long ago. `requestAdminRelaunch`
 * therefore reports the outcome and leaves the UI to whoever can still act.
 */
const openElevationDeclinedDialog = async (): Promise<void> => {
  // The prompt has to be seen. A launch that begins with the dashboard hidden,
  // an auto-launch or the start-minimized preference, would otherwise open this
  // dialog behind an invisible window while startup stays gated on it.
  let surfaced = false;
  try {
    surfaced = await awaitWithTimeout(
      surfaceMainWindow(),
      ELEVATION_SURFACE_TIMEOUT_MS,
      "Window surface",
    );
  } catch (error) {
    getLogger().warning(
      `Could not confirm the main window before the elevation decline dialog: ${error}`,
    );
  }
  // Surfacing is a round trip, so the startup watchdog can let this launch
  // continue while it is in flight. A dialog after that would ask about a
  // prompt this run has stopped waiting on, which is what `relaunchLapsed`
  // prevents for a result that arrives late.
  if (!getAppState().settings.elevationStartupPending) {
    return;
  }
  if (!surfaced) {
    // The window cannot be shown, so the dialog would be unanswerable and the
    // gate would never release. Continue unelevated instead, which is what the
    // dialog's own default button does.
    getLogger().error(
      "Could not show the main window, so the elevation decline dialog would be invisible; continuing without elevation",
    );
    launchNormallyAfterElevationDecline();
    return;
  }
  produceAppState((draft) => {
    draft.settings.elevationDeclinedDialogOpen = true;
  });
};

/** "Close mausVoice" — process exit, not hide-to-tray. */
export const quitAfterElevationDecline = (): Promise<void> => quitApp();

export const shouldRunStartupElevation = (opts: {
  isMainWindow: boolean;
  platform: Platform;
}): boolean => opts.isMainWindow && opts.platform === "windows";

/**
 * After `requestAdminRelaunch`, keep the gate closed on cancel (the decline
 * dialog owns the next transition) and on require-restart (this process is
 * exiting). Every other outcome — already elevated, failed, or invoke error —
 * continues unelevated startup.
 */
export const shouldReleaseElevationGateAfterRelaunch = (
  result: NativeSetupResult | null,
): boolean => result !== "cancelled" && result !== "require-restart";

/** True once the Windows elevation pre-flight has released the startup gate. */
export const isElevationStartupReady = (
  elevationStartupPending: boolean,
): boolean => !elevationStartupPending;

/**
 * Single predicate for every post-gate init step (auth, streams, receivers,
 * final `initialized`, router). Extra prerequisites stay local to the step.
 */
export const canRunPostElevationInit = (
  elevationReady: boolean,
  ...prerequisites: boolean[]
): boolean => elevationReady && prerequisites.every(Boolean);

export const isReadyForFullApp = (
  initialized: boolean,
  elevationReady: boolean,
): boolean => canRunPostElevationInit(elevationReady, initialized);

// The whole app gates on this pre-flight, so neither the prefs read nor the
// native relaunch may wait forever: a hung SQLite query or IPC call would
// otherwise pin the UI on the loading screen with no way out.
const PREFLIGHT_PREFS_TIMEOUT_MS = 15_000;
// Generous: a UAC prompt can sit unread while the user is away. The watchdog
// exists for a genuinely hung IPC, not for a slow human.
const ELEVATION_RELAUNCH_WATCHDOG_MS = 5 * 60_000;
// Showing the window is an IPC call on a launch that is still gated on this
// pre-flight, so a call that never settles must not hold the gate: after this
// it counts as not shown and the launch continues unelevated.
const ELEVATION_SURFACE_TIMEOUT_MS = 15_000;

const awaitWithTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Windows "Always run as administrator" pre-flight.
 *
 * Reads only the admin-on-startup bit from prefs (no auth), then either
 * relaunches elevated or leaves the gate pending for the decline dialog.
 * Callers must invoke this before attaching auth listeners.
 */
export const runStartupElevationPreflight = async (opts: {
  isMainWindow: boolean;
  platform: Platform;
}): Promise<void> => {
  if (!shouldRunStartupElevation(opts)) {
    releaseElevationStartupGate();
    return;
  }

  let wantsAdmin = false;
  try {
    const stored = await awaitWithTimeout(
      getUserPreferencesRepo().getUserPreferences(),
      PREFLIGHT_PREFS_TIMEOUT_MS,
      "Reading startup elevation preference",
    );
    wantsAdmin = stored?.alwaysRequestAdminOnStartup === true;
    // Seed the store early so later init sees a consistent prefs snapshot
    // without waiting on auth. Route through the shared write-site so the
    // derived feature settings apply exactly like a normal prefs load.
    // refreshCurrentUser will overwrite if needed.
    if (stored) {
      produceAppState((draft) => {
        setUserPreferences(draft, stored);
      });
    }
  } catch (error) {
    getLogger().warning(
      `Failed to read admin-on-startup preference; continuing without elevation: ${error}`,
    );
    releaseElevationStartupGate();
    return;
  }

  if (!wantsAdmin) {
    releaseElevationStartupGate();
    return;
  }

  getLogger().info("Requesting administrator relaunch before full app startup");
  let relaunchLapsed = false;
  const relaunch = requestAdminRelaunch().then((result) => {
    // A result arriving after the watchdog must not reopen the gate or
    // restart an app that already launched unelevated. It must not open the
    // decline dialog either: that dialog is where a live decline is answered,
    // and it holds the gate closed, so showing it for a result the pre-flight
    // has already discarded would put the user in a dialog about a prompt this
    // run is no longer waiting on.
    if (relaunchLapsed) {
      getLogger().warning(
        "Ignoring administrator relaunch result that arrived after the startup watchdog",
      );
      return null;
    }
    if (result === "cancelled") {
      // Detached on purpose: the relaunch result must settle for the watchdog
      // either way, and the dialog reports its own failures.
      void openElevationDeclinedDialog().catch((error) => {
        getLogger().error(
          `Failed to open the elevation decline dialog: ${error}`,
        );
      });
    }
    return result;
  });
  let result: NativeSetupResult | null;
  try {
    result = await awaitWithTimeout(
      relaunch,
      ELEVATION_RELAUNCH_WATCHDOG_MS,
      "Administrator relaunch",
    );
  } catch (error) {
    relaunchLapsed = true;
    getLogger().warning(
      `Administrator relaunch did not settle; continuing without elevation: ${error}`,
    );
    result = null;
  }
  // `null` covers both a watchdog lapse and a relaunch that errored
  // internally; both must start unelevated rather than hold the gate.
  if (result === null || shouldReleaseElevationGateAfterRelaunch(result)) {
    releaseElevationStartupGate();
  }
};
