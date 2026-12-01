import { useEffect } from "react";
import type { PillLoadingIndicator } from "@maus-inc/types";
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
//
// A push that never settles would otherwise hold the queue forever, so each
// push is bounded. The late result of a timed-out push is ignored; the queue
// moves on to the newest choice.
const PUSH_TIMEOUT_MS = 5000;

let latestStyle: PillLoadingIndicator | null = null;
let draining: Promise<void> | null = null;

const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`native push timed out after ${ms} ms`)),
      ms,
    );
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

// Each step sends the newest pending choice, then drains again. The recursion
// runs only after the previous push has settled, so pushes stay sequential.
const drain = async (): Promise<void> => {
  const style = latestStyle;
  if (style === null) {
    draining = null;
    return;
  }
  latestStyle = null;
  try {
    await withTimeout(pushPillLoadingIndicatorToNative(style), PUSH_TIMEOUT_MS);
  } catch (error) {
    getLogger().warning(
      `Failed to push pill loading indicator to native pill: ${error}`,
    );
  }
  return drain();
};

const requestPush = (style: PillLoadingIndicator): void => {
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
