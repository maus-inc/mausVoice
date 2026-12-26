import { useEffect } from "react";
import { pushPillLoadingIndicatorToNative } from "../actions/windows-sync.actions";
import { useAppStore } from "../store";
import { createLatestNativePush } from "../utils/latest-native-push";
import { getLogger } from "../utils/log.utils";
import { getMyUserPreferences } from "../utils/user.utils";

// Push on mount and changes from the main window. The queue coalesces changes,
// bounds a stalled native call and repairs late delivery of an old choice.
const requestPush = createLatestNativePush(
  pushPillLoadingIndicatorToNative,
  (error) =>
    getLogger().warning(
      `Failed to push pill loading indicator to native pill: ${error}`,
    ),
);

export const usePushPillLoadingIndicator = (isMainWindow: boolean) => {
  const pillLoadingIndicator = useAppStore(
    (state) => getMyUserPreferences(state)?.pillLoadingIndicator ?? "verbatim",
  );
  useEffect(() => {
    if (!isMainWindow) return;
    requestPush(pillLoadingIndicator);
  }, [isMainWindow, pillLoadingIndicator]);
};
