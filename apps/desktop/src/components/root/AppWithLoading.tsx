import { type ComponentProps, useEffect, useState } from "react";
import { isReadyForFullApp } from "../../actions/elevation.actions";
import { loadHotkeys } from "../../actions/hotkey.actions";
import { useElevationStartupReady } from "../../hooks/elevation.hooks";
import Router from "../../router";
import { getAppState, useAppStore } from "../../store";
import type { ActionStatus } from "../../types/state.types";
import { isMainLocalDataWindow } from "../../utils/local-data-write-gate";
import { usePrewarmDashboardKeycap } from "../common/keycap3d.prewarm";
import { ClearLocalDataDialog } from "../settings/ClearLocalDataDialog";
import { AppSideEffects } from "./AppSideEffects";
import { AppViewport } from "./AppViewport";
import { DictationSideEffects } from "./DictationSideEffects";
import { ElevationDeclinedDialog } from "./ElevationDeclinedDialog";
import { EditWatchSideEffects } from "./EditWatchSideEffects";
import { KeyPressSideEffects } from "./KeyPressSideEffects";
import { LocateGestureSideEffects } from "./LocateGestureSideEffects";
import { MigratorSideEffects } from "./MigratorSideEffects";
import { PillBoundaryDeformationSideEffects } from "./PillBoundaryDeformationSideEffects";
import { PillLoadingIndicatorSideEffects } from "./PillLoadingIndicatorSideEffects";
import { SessionSideEffects } from "./SessionSideEffects";
import { LoadingApp } from "./LoadingApp";
import { StartupError } from "./StartupError";
import { UpdateDialog } from "./UpdateDialog";

// Like the shortcut watchdog, this is a recovery boundary, not a readiness
// signal: an unresponsive user/preferences initializer must not leave a spinner
// forever, and timing out must never make unknown data look ready.
const INITIALIZATION_TIMEOUT_MS = 30_000;

type StartupErrorReason = ComponentProps<typeof StartupError>["reason"];

const getStartupError = ({
  elevationReady,
  routerStarted,
  isComposerWindow,
  initialized,
  hotkeysStatus,
  initializationTimedOut,
}: {
  elevationReady: boolean;
  routerStarted: boolean;
  isComposerWindow: boolean;
  initialized: boolean;
  hotkeysStatus: ActionStatus;
  initializationTimedOut: boolean;
}): StartupErrorReason | null => {
  if (!elevationReady) return null;
  if (!routerStarted && !isComposerWindow && hotkeysStatus === "error") {
    return "shortcuts";
  }
  if (!initialized && initializationTimedOut) return "initialization";
  return null;
};

const useStartupGate = (elevationReady: boolean, isComposerWindow: boolean) => {
  const initialized = useAppStore((state) => state.initialized);
  const hotkeysStatus = useAppStore((state) => state.settings.hotkeysStatus);
  const [routerStarted, setRouterStarted] = useState(false);
  const [initializationTimedOut, setInitializationTimedOut] = useState(false);
  const initializedForApp = isReadyForFullApp(initialized, elevationReady);

  useEffect(() => {
    // This must run outside the router: waiting for its former RootSideEffects
    // owner while holding the router closed would deadlock startup. The status
    // check also prevents StrictMode from issuing a second initial read.
    if (elevationReady && getAppState().settings.hotkeysStatus === "idle") {
      // The composer never uses shortcuts; its background read should not
      // interrupt transcript review with an unrelated retry notification.
      void loadHotkeys({ notifyOnError: !isComposerWindow });
    }
  }, [elevationReady, isComposerWindow, hotkeysStatus]);

  useEffect(() => {
    if (initializedForApp && hotkeysStatus === "success") {
      setRouterStarted(true);
    }
  }, [initializedForApp, hotkeysStatus]);

  useEffect(() => {
    // Auth changes can close the router again after it has started. Each new
    // initialization needs its own watchdog, not only the first launch.
    if (!elevationReady || initialized) {
      setInitializationTimedOut(false);
      return;
    }
    const timer = setTimeout(
      () => setInitializationTimedOut(true),
      INITIALIZATION_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [elevationReady, initialized]);

  return {
    readyForApp:
      initializedForApp &&
      (isComposerWindow || routerStarted || hotkeysStatus === "success"),
    // Do not start recording before the user and preferences have initialized.
    // Once started, keep the existing dictation owner mounted across a later
    // reinitialization so an active take is not torn down by navigation/auth.
    canStartDictation:
      routerStarted || (initializedForApp && hotkeysStatus === "success"),
    errorReason: getStartupError({
      elevationReady,
      routerStarted,
      isComposerWindow,
      initialized,
      hotkeysStatus,
      initializationTimedOut,
    }),
  };
};

const StartupContent = ({
  readyForApp,
  errorReason,
}: {
  readyForApp: boolean;
  errorReason: StartupErrorReason | null;
}) => {
  if (readyForApp) return <Router />;
  if (errorReason) return <StartupError reason={errorReason} />;
  return <LoadingApp />;
};

export const AppWithLoading = () => {
  usePrewarmDashboardKeycap();

  const hotkeyStrategy = useAppStore((state) => state.hotkeyStrategy);
  const isMainWindow = isMainLocalDataWindow();
  // A separate composer webview must emit its ready handshake promptly and
  // does not render dashboard shortcuts. Its read still runs in the background.
  const isComposerWindow =
    !isMainWindow && /^\/composer(?:\/|$)/.test(window.location.pathname);
  // Hold the full app (auth, dashboard, dictation) behind the Windows
  // elevation pre-flight. Cleared immediately on non-Windows / once the UAC
  // decision is resolved (including "Launch normally").
  const elevationReady = useElevationStartupReady();
  const { readyForApp, canStartDictation, errorReason } = useStartupGate(
    elevationReady,
    isComposerWindow,
  );

  return (
    <>
      {/* Elevation gate runs inside AppSideEffects; always mount it. */}
      <AppSideEffects />
      <PillBoundaryDeformationSideEffects />
      <PillLoadingIndicatorSideEffects />
      <ElevationDeclinedDialog />
      {/* Only the main window can complete an interrupted wipe. Its recovery
          must remain reachable even while the router and startup gate are closed. */}
      {isMainWindow && <ClearLocalDataDialog />}
      {elevationReady && (
        <>
          {hotkeyStrategy === "bridge" && <KeyPressSideEffects />}
          <LocateGestureSideEffects />
          <UpdateDialog />
          <MigratorSideEffects />
          {canStartDictation && <DictationSideEffects />}
          <EditWatchSideEffects />
          <SessionSideEffects />
        </>
      )}
      <AppViewport>
        <StartupContent readyForApp={readyForApp} errorReason={errorReason} />
      </AppViewport>
    </>
  );
};
