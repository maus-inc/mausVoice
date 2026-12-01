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
//
// This hook is the only place that pushes a change. Pushes never overlap: while
// one is in flight, a newer choice replaces any choice still waiting, and the
// newest one is sent when the in-flight push settles. Out-of-order arrival
// therefore cannot leave the native pill on a stale style, and a burst of
// changes costs at most one extra push.
let latestStyle: string | null = null;
let draining: Promise<void> | null = null;

const drain = async (): Promise<void> => {
  while (latestStyle !== null) {
    const style = latestStyle;
    latestStyle = null;
    try {
      await pushPillLoadingIndicatorToNative(style);
    } catch (error) {
      getLogger().warning(
        `Failed to push pill loading indicator to native pill: ${error}`,
      );
    }
  }
  draining = null;
};

const requestPush = (style: string): void => {
  latestStyle = style;
  draining ??= drain();
};

export const usePushPillLoadingIndicator = (isMainWindow: boolean) => {
  const pillLoadingIndicator = useAppStore(
    (state) => getMyUserPreferences(state)?.pillLoadingIndicator ?? "verbatim",
  );
  useEffect(() => {
    if (!isMainWindow) return;
    requestPush(pillLoadingIndicator);
  }, [isMainWindow, pillLoadingIndicator]);
};
