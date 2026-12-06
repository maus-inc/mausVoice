import { useEffect, useState } from "react";
import { isReadyForFullApp } from "../../actions/elevation.actions";
import { loadHotkeys } from "../../actions/hotkey.actions";
import { useElevationStartupReady } from "../../hooks/elevation.hooks";
import Router from "../../router";
import { getAppState, useAppStore } from "../../store";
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
import { PillLoadingIndicatorSideEffects } from "./PillLoadingIndicatorSideEffects";
import { SessionSideEffects } from "./SessionSideEffects";
import { LoadingApp } from "./LoadingApp";
import { StartupError } from "./StartupError";
import { UpdateDialog } from "./UpdateDialog";

// Like the shortcut watchdog, this is a recovery boundary, not a readiness
// signal: an unresponsive user/preferences initializer must not leave a spinner
// forever, and timing out must never make unknown data look ready.
const INITIALIZATION_TIMEOUT_MS = 30_000;

export const AppWithLoading = () => {
  usePrewarmDashboardKeycap();

  const initialized = useAppStore((state) => state.initialized);
  const hotkeyStrategy = useAppStore((state) => state.hotkeyStrategy);
  const hotkeysStatus = useAppStore((state) => state.settings.hotkeysStatus);
  const [routerStarted, setRouterStarted] = useState(false);
  const [initializationTimedOut, setInitializationTimedOut] = useState(false);
  const isMainWindow = isMainLocalDataWindow();
  // A separate composer webview must emit its ready handshake promptly and
  // does not render dashboard shortcuts. Its read still runs in the background.
  const isComposerWindow =
    !isMainWindow && /^\/composer(?:\/|$)/.test(window.location.pathname);
  // Hold the full app (auth, dashboard, dictation) behind the Windows
  // elevation pre-flight. Cleared immediately on non-Windows / once the UAC
  // decision is resolved (including "Launch normally").
  const elevationReady = useElevationStartupReady();
  const initializedForApp = isReadyForFullApp(initialized, elevationReady);
  const readyForApp =
    initializedForApp &&
    (isComposerWindow || routerStarted || hotkeysStatus === "success");

  useEffect(() => {
    // This must run outside the router: waiting for its former RootSideEffects
    // owner while holding the router closed would deadlock startup. The status
    // check also prevents StrictMode from issuing a second initial read.
    if (elevationReady && getAppState().settings.hotkeysStatus === "idle") {
      void loadHotkeys();
    }
  }, [elevationReady]);

  useEffect(() => {
    if (initializedForApp && hotkeysStatus === "success") {
      setRouterStarted(true);
    }
  }, [initializedForApp, hotkeysStatus]);

  useEffect(() => {
    if (!elevationReady || initialized || routerStarted) {
      setInitializationTimedOut(false);
      return;
    }
    const timer = setTimeout(
      () => setInitializationTimedOut(true),
      INITIALIZATION_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [elevationReady, initialized, routerStarted]);

  return (
    <>
      {/* Elevation gate runs inside AppSideEffects; always mount it. */}
      <AppSideEffects />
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
          {(routerStarted || hotkeysStatus === "success") && (
            <DictationSideEffects />
          )}
          <EditWatchSideEffects />
          <SessionSideEffects />
        </>
      )}
      <AppViewport>
        {readyForApp ? (
          <Router />
        ) : elevationReady && !routerStarted && hotkeysStatus === "error" ? (
          <StartupError reason="shortcuts" />
        ) : elevationReady &&
          !initialized &&
          !routerStarted &&
          initializationTimedOut ? (
          <StartupError reason="initialization" />
        ) : (
          <LoadingApp />
        )}
      </AppViewport>
    </>
  );
};
