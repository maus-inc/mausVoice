import { useEffect } from "react";
import { pushPillBoundaryDeformationToNative } from "../actions/windows-sync.actions";
import { useAppStore } from "../store";
import { createLatestNativePush } from "../utils/latest-native-push";
import { getLogger } from "../utils/log.utils";
import { getMyUserPreferences } from "../utils/user.utils";

// Even boolean writes can complete out of order: only the newest preference
// may win after rapid toggles or a delayed native call.
const requestPush = createLatestNativePush(
  pushPillBoundaryDeformationToNative,
  (error) =>
    getLogger().warning(
      `Failed to push pill boundary deformation to native pill: ${error}`,
    ),
);

export const usePushPillBoundaryDeformation = (isMainWindow: boolean) => {
  const enabled = useAppStore(
    (state) => getMyUserPreferences(state)?.pillBoundaryDeformation ?? true,
  );
  useEffect(() => {
    if (!isMainWindow) return;
    requestPush(enabled);
  }, [isMainWindow, enabled]);
};
