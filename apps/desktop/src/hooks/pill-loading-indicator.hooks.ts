import { useEffect } from "react";
import { pushPillLoadingIndicatorToNative } from "../actions/windows-sync.actions";
import { useAppStore } from "../store";
import { getLogger } from "../utils/log.utils";
import { getMyUserPreferences } from "../utils/user.utils";

// Keeps the native pill's loading indicator in step with the saved choice. The
// indicator applies on every platform, so unlike placement this push has no
// Windows gate. Pushed on mount so a saved "circular" choice survives a restart,
// and again on change so it applies without a restart. Main-window-only for the
// same process-global reason as the other native pill pushes.
export const usePushPillLoadingIndicator = (isMainWindow: boolean) => {
  const pillLoadingIndicator = useAppStore(
    (state) => getMyUserPreferences(state)?.pillLoadingIndicator ?? "verbatim",
  );
  useEffect(() => {
    if (!isMainWindow) return;
    pushPillLoadingIndicatorToNative(pillLoadingIndicator).catch(
      (error: unknown) => {
        getLogger().warning(
          `Failed to push pill loading indicator to native pill: ${error}`,
        );
      },
    );
  }, [isMainWindow, pillLoadingIndicator]);
};
