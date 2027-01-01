import { useEffect } from "react";
import { pushPillPlacementToNative } from "../actions/windows-sync.actions";
import { useAppStore } from "../store";
import { isWindows } from "../utils/env.utils";
import { getLogger } from "../utils/log.utils";
import { getMyUserPreferences } from "../utils/user.utils";

/**
 * Keeps the native Windows pill on the persisted placement.
 *
 * The pill starts bottom-anchored in its static cell, so the preference has to
 * be pushed on mount, on change, and after the resume coordinator replaced a
 * process that had exited. Without the mount push a "top" user sees the pill
 * fall back to bottom after every restart until they toggle the setting again,
 * and a replacement process starts on the same default. The replacement is
 * announced through `pillResyncRevision`, which is why it is a dependency here
 * rather than a second effect.
 *
 * Windows-only, because the macOS overlay ignores placement and the GTK pill
 * protocol has no placement message.
 */
export const usePillPlacementSync = (isMainWindow: boolean) => {
  const pillPlacement = useAppStore(
    (state) => getMyUserPreferences(state)?.pillPlacement ?? "bottom",
  );
  const pillResyncRevision = useAppStore((state) => state.pillResyncRevision);

  useEffect(() => {
    if (!isMainWindow || !isWindows()) return;
    pushPillPlacementToNative(pillPlacement).catch((error: unknown) => {
      getLogger().warning(
        `Failed to push pill placement to native pill: ${error}`,
      );
    });
  }, [isMainWindow, pillPlacement, pillResyncRevision]);
};
