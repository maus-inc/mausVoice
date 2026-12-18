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
// This hook is the only place that pushes a change. Pushes are sequential: while
// one is in flight, a newer choice replaces any choice still waiting, and the
// newest one is sent when the in-flight push settles. A burst of changes costs
// at most one extra push.
//
// One exception is a push that never settles. It would otherwise hold the queue
// forever, so each push is bounded and the queue moves on to the newest choice
// while the stalled call is still outstanding. Such a call can still land after
// a newer one, so when it does settle and the current choice has moved on, the
// current choice is sent again. The native pill then ends on the newest choice.
const PUSH_TIMEOUT_MS = 5000;

class PushTimedOutError extends Error {
  constructor(ms: number) {
    super(`native push timed out after ${ms} ms`);
    this.name = "PushTimedOutError";
  }
}

let latestStyle: PillLoadingIndicator | null = null;
let desiredStyle: PillLoadingIndicator | null = null;
let draining: Promise<void> | null = null;

const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PushTimedOutError(ms)), ms);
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
// runs after the previous push settles or is abandoned on timeout.
const drain = async (): Promise<void> => {
  const style = latestStyle;
  if (style === null) {
    draining = null;
    return;
  }
  latestStyle = null;
  const work = pushPillLoadingIndicatorToNative(style);
  try {
    await withTimeout(work, PUSH_TIMEOUT_MS);
  } catch (error) {
    getLogger().warning(
      `Failed to push pill loading indicator to native pill: ${error}`,
    );
    if (error instanceof PushTimedOutError) {
      // The stalled call may land after a newer choice. Once it settles, send
      // the current choice again if it has moved on, so the native pill ends on it.
      const resendIfStale = () => {
        if (desiredStyle !== null && desiredStyle !== style) {
          requestPush(desiredStyle);
        }
      };
      void work.then(resendIfStale, resendIfStale);
    }
  }
  return drain();
};

const requestPush = (style: PillLoadingIndicator): void => {
  desiredStyle = style;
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
