import { useEffect } from "react";
import { pushPillBoundaryDeformationToNative } from "../actions/windows-sync.actions";
import { useAppStore } from "../store";
import { getLogger } from "../utils/log.utils";
import { getMyUserPreferences } from "../utils/user.utils";

// Keeps the native pill's window-boundary setting in step with the saved
// preference. Pushed on mount so a saved "off" survives a restart, and again on
// change so it applies without one.
//
// No queue, unlike the loading indicator: that one coalesces a burst of strings
// because a stale value can land after a newer one and there is a single right
// answer. A boolean is idempotent, so the last write wins whatever the order and
// a repeated value costs one redundant message the pill applies to the same
// state.
export const usePushPillBoundaryDeformation = (isMainWindow: boolean) => {
  const enabled = useAppStore(
    (state) => getMyUserPreferences(state)?.pillBoundaryDeformation ?? true,
  );
  useEffect(() => {
    if (!isMainWindow) return;
    void pushPillBoundaryDeformationToNative(enabled).catch(
      (error: unknown) => {
        getLogger().warning(
          `Failed to push pill boundary deformation to native pill: ${error}`,
        );
      },
    );
  }, [isMainWindow, enabled]);
};
