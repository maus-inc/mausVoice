import type { UserPreferences } from "@maus-inc/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, setAppState } from "../store";
import { createDefaultPreferences } from "./user.actions";

const {
  prefsRepoMock,
  requestAdminRelaunchMock,
  quitAppMock,
  loggerMock,
  surfaceMainWindowMock,
} = vi.hoisted(() => ({
  prefsRepoMock: {
    getUserPreferences: vi.fn(),
  },
  requestAdminRelaunchMock: vi.fn(),
  quitAppMock: vi.fn(() => Promise.resolve(undefined)),
  loggerMock: {
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
  },
  surfaceMainWindowMock: vi.fn(() => Promise.resolve(true)),
}));

vi.mock("../utils/window.utils", () => ({
  surfaceMainWindow: () => surfaceMainWindowMock(),
}));

vi.mock("../repos", () => ({
  getUserPreferencesRepo: () => prefsRepoMock,
}));

vi.mock("./native.actions", () => ({
  requestAdminRelaunch: requestAdminRelaunchMock,
  quitApp: quitAppMock,
}));

vi.mock("../utils/log.utils", () => ({ getLogger: () => loggerMock }));

const {
  canRunPostElevationInit,
  isElevationStartupReady,
  isReadyForFullApp,
  launchNormallyAfterElevationDecline,
  quitAfterElevationDecline,
  releaseElevationStartupGate,
  runStartupElevationPreflight,
  shouldReleaseElevationGateAfterRelaunch,
  shouldRunStartupElevation,
} = await import("./elevation.actions");

const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);

const prefsWithAdmin = (enabled: boolean): UserPreferences => ({
  ...createDefaultPreferences(),
  alwaysRequestAdminOnStartup: enabled,
});

beforeEach(() => {
  vi.clearAllMocks();
  resetState();
});

afterEach(() => {
  vi.clearAllMocks();
  resetState();
});

describe("elevation gate state transitions", () => {
  it("releaseElevationStartupGate clears only the pending flag", () => {
    setAppState({
      settings: {
        ...getAppState().settings,
        elevationStartupPending: true,
        elevationDeclinedDialogOpen: true,
      },
    });

    releaseElevationStartupGate();

    expect(getAppState().settings.elevationStartupPending).toBe(false);
    expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(true);
  });

  it("launchNormallyAfterElevationDecline closes the dialog and releases the gate", () => {
    setAppState({
      settings: {
        ...getAppState().settings,
        elevationStartupPending: true,
        elevationDeclinedDialogOpen: true,
      },
    });

    launchNormallyAfterElevationDecline();

    expect(getAppState().settings.elevationStartupPending).toBe(false);
    expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(false);
  });

  it("quitAfterElevationDecline delegates to quitApp", async () => {
    await quitAfterElevationDecline();
    expect(quitAppMock).toHaveBeenCalledTimes(1);
  });
});

describe("elevation gate policy", () => {
  it("runs only on the Windows main window", () => {
    expect(
      shouldRunStartupElevation({ isMainWindow: true, platform: "windows" }),
    ).toBe(true);
    expect(
      shouldRunStartupElevation({ isMainWindow: false, platform: "windows" }),
    ).toBe(false);
    expect(
      shouldRunStartupElevation({ isMainWindow: true, platform: "macos" }),
    ).toBe(false);
    expect(
      shouldRunStartupElevation({ isMainWindow: true, platform: "linux" }),
    ).toBe(false);
  });

  it("holds the gate after cancel or require-restart", () => {
    expect(shouldReleaseElevationGateAfterRelaunch("cancelled")).toBe(false);
    expect(shouldReleaseElevationGateAfterRelaunch("require-restart")).toBe(
      false,
    );
    expect(shouldReleaseElevationGateAfterRelaunch("success")).toBe(true);
    expect(shouldReleaseElevationGateAfterRelaunch("failed")).toBe(true);
    expect(shouldReleaseElevationGateAfterRelaunch(null)).toBe(true);
  });

  it("treats a released gate as the single elevation-readiness signal", () => {
    expect(isElevationStartupReady(true)).toBe(false);
    expect(isElevationStartupReady(false)).toBe(true);
    expect(canRunPostElevationInit(false)).toBe(false);
    expect(canRunPostElevationInit(true)).toBe(true);
    expect(canRunPostElevationInit(true, true, false)).toBe(false);
    expect(canRunPostElevationInit(true, true, true)).toBe(true);
  });

  it("keeps the router behind both initialized and the elevation gate", () => {
    expect(isReadyForFullApp(false, false)).toBe(false);
    expect(isReadyForFullApp(true, false)).toBe(false);
    expect(isReadyForFullApp(false, true)).toBe(false);
    expect(isReadyForFullApp(true, true)).toBe(true);
  });
});

describe("runStartupElevationPreflight", () => {
  it("releases the gate without reading prefs off the Windows main window", async () => {
    await runStartupElevationPreflight({
      isMainWindow: true,
      platform: "macos",
    });

    expect(prefsRepoMock.getUserPreferences).not.toHaveBeenCalled();
    expect(requestAdminRelaunchMock).not.toHaveBeenCalled();
    expect(getAppState().settings.elevationStartupPending).toBe(false);
  });

  it("releases the gate when the admin-on-startup pref is off", async () => {
    prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
      prefsWithAdmin(false),
    );

    await runStartupElevationPreflight({
      isMainWindow: true,
      platform: "windows",
    });

    expect(requestAdminRelaunchMock).not.toHaveBeenCalled();
    expect(getAppState().settings.elevationStartupPending).toBe(false);
    expect(getAppState().userPrefs?.alwaysRequestAdminOnStartup).toBe(false);
  });

  it("releases the gate when the prefs read fails", async () => {
    prefsRepoMock.getUserPreferences.mockRejectedValueOnce(
      new Error("sqlite down"),
    );

    await runStartupElevationPreflight({
      isMainWindow: true,
      platform: "windows",
    });

    expect(requestAdminRelaunchMock).not.toHaveBeenCalled();
    expect(getAppState().settings.elevationStartupPending).toBe(false);
    expect(loggerMock.warning).toHaveBeenCalled();
  });

  it("shows the decline dialog on screen, not behind a hidden window", async () => {
    // Auto-launch and the start-minimized preference both begin with the
    // dashboard hidden. The dialog is the only thing the person can act on, so
    // opening it has to bring the window forward.
    prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
      prefsWithAdmin(true),
    );
    requestAdminRelaunchMock.mockResolvedValueOnce("cancelled");

    await runStartupElevationPreflight({
      isMainWindow: true,
      platform: "windows",
    });

    await vi.waitFor(() => {
      expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(true);
    });
    expect(surfaceMainWindowMock).toHaveBeenCalledTimes(1);
  });

  it("continues without elevation when the window cannot be shown", async () => {
    // A dialog the person cannot see would hold the gate forever. Falling back
    // to the dialog's own default is the only outcome that keeps the app usable.
    prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
      prefsWithAdmin(true),
    );
    requestAdminRelaunchMock.mockResolvedValueOnce("cancelled");
    surfaceMainWindowMock.mockResolvedValueOnce(false);

    await runStartupElevationPreflight({
      isMainWindow: true,
      platform: "windows",
    });

    await vi.waitFor(() => {
      expect(getAppState().settings.elevationStartupPending).toBe(false);
    });
    expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(false);
    expect(loggerMock.error).toHaveBeenCalled();
  });

  it("does not open the dialog once startup has stopped waiting", async () => {
    // Surfacing is a round trip. If the startup watchdog lets the launch
    // continue while it is in flight, the dialog would ask about a prompt this
    // run has already moved past.
    prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
      prefsWithAdmin(true),
    );
    requestAdminRelaunchMock.mockResolvedValueOnce("cancelled");
    let resolveSurface: (surfaced: boolean) => void = () => {};
    surfaceMainWindowMock.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveSurface = resolve;
      }),
    );

    const preflight = runStartupElevationPreflight({
      isMainWindow: true,
      platform: "windows",
    });
    await vi.waitFor(() => {
      expect(surfaceMainWindowMock).toHaveBeenCalled();
    });

    releaseElevationStartupGate();
    resolveSurface(true);
    await preflight;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(false);
  });

  it("continues unelevated when showing the window never settles", async () => {
    // The launch is gated on this pre-flight, so a surface call that hangs must
    // not hold it: it counts as not shown and the launch carries on.
    prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
      prefsWithAdmin(true),
    );
    requestAdminRelaunchMock.mockResolvedValueOnce("cancelled");
    surfaceMainWindowMock.mockReturnValueOnce(new Promise<boolean>(() => {}));
    vi.useFakeTimers();
    try {
      const preflight = runStartupElevationPreflight({
        isMainWindow: true,
        platform: "windows",
      });
      await vi.advanceTimersByTimeAsync(16_000);
      await preflight;

      expect(getAppState().settings.elevationStartupPending).toBe(false);
      expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(false);
      expect(loggerMock.warning).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not surface the window for a relaunch that is not declined", async () => {
    prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
      prefsWithAdmin(true),
    );
    requestAdminRelaunchMock.mockResolvedValueOnce("success");

    await runStartupElevationPreflight({
      isMainWindow: true,
      platform: "windows",
    });

    expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(false);
    expect(surfaceMainWindowMock).not.toHaveBeenCalled();
  });

  it("holds the gate on cancelled so Launch normally owns the release", async () => {
    prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
      prefsWithAdmin(true),
    );
    requestAdminRelaunchMock.mockResolvedValueOnce("cancelled");

    await runStartupElevationPreflight({
      isMainWindow: true,
      platform: "windows",
    });

    expect(requestAdminRelaunchMock).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.elevationStartupPending).toBe(true);
    // The pre-flight is the decline dialog's owner: only it knows the result
    // arrived while the gate was still being held for it.
    await vi.waitFor(() => {
      expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(true);
    });

    launchNormallyAfterElevationDecline();
    expect(getAppState().settings.elevationStartupPending).toBe(false);
    expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(false);
  });

  it.each(["success", "failed", null] as const)(
    "leaves the decline dialog closed after relaunch result %s",
    async (result) => {
      prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
        prefsWithAdmin(true),
      );
      requestAdminRelaunchMock.mockResolvedValueOnce(result);

      await runStartupElevationPreflight({
        isMainWindow: true,
        platform: "windows",
      });

      expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(false);
    },
  );

  it("holds the gate on require-restart until process exit", async () => {
    prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
      prefsWithAdmin(true),
    );
    requestAdminRelaunchMock.mockResolvedValueOnce("require-restart");

    await runStartupElevationPreflight({
      isMainWindow: true,
      platform: "windows",
    });

    expect(getAppState().settings.elevationStartupPending).toBe(true);
  });

  it.each(["success", "failed", null] as const)(
    "releases the gate after relaunch result %s",
    async (result) => {
      prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
        prefsWithAdmin(true),
      );
      requestAdminRelaunchMock.mockResolvedValueOnce(result);

      await runStartupElevationPreflight({
        isMainWindow: true,
        platform: "windows",
      });

      expect(getAppState().settings.elevationStartupPending).toBe(false);
    },
  );
  it("releases the gate when the prefs read hangs past the watchdog", async () => {
    vi.useFakeTimers();
    try {
      prefsRepoMock.getUserPreferences.mockReturnValueOnce(
        new Promise(() => undefined), // never settles
      );

      const pending = runStartupElevationPreflight({
        isMainWindow: true,
        platform: "windows",
      });
      await vi.advanceTimersByTimeAsync(60_000);
      await pending;

      expect(requestAdminRelaunchMock).not.toHaveBeenCalled();
      expect(getAppState().settings.elevationStartupPending).toBe(false);
      expect(loggerMock.warning).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases the gate when the admin relaunch hangs, and ignores the late result", async () => {
    vi.useFakeTimers();
    try {
      prefsRepoMock.getUserPreferences.mockResolvedValueOnce(
        prefsWithAdmin(true),
      );
      let resolveLate: ((value: string) => void) | undefined;
      requestAdminRelaunchMock.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveLate = resolve;
        }),
      );

      const pending = runStartupElevationPreflight({
        isMainWindow: true,
        platform: "windows",
      });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await pending;

      expect(getAppState().settings.elevationStartupPending).toBe(false);
      expect(loggerMock.warning).toHaveBeenCalled();

      // A relaunch result that arrives after the watchdog must not reopen the
      // gate or relaunch a session that already launched unelevated, and it
      // must not raise the decline dialog: that dialog holds the gate closed,
      // so opening it for a discarded result would hand the user a prompt about
      // a UAC request this run has already given up on.
      resolveLate?.("cancelled");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(getAppState().settings.elevationStartupPending).toBe(false);
      expect(getAppState().settings.elevationDeclinedDialogOpen).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("seeds prefs through the shared write-site so derived settings are applied", async () => {
    prefsRepoMock.getUserPreferences.mockResolvedValueOnce({
      ...prefsWithAdmin(false),
      hallucinationFilterEnabled: false,
      reviewBeforeInsert: true,
    });

    await runStartupElevationPreflight({
      isMainWindow: true,
      platform: "windows",
    });

    expect(getAppState().settings.hallucinationFilterEnabled).toBe(false);
    expect(getAppState().settings.reviewBeforeInsert).toBe(true);
  });
});
