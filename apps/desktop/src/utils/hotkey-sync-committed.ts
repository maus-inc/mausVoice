import { createLoadedHotkeySyncScope } from "./hotkey-sync-readiness";
import { createHotkeySyncAttempt } from "./hotkey-sync-reporting";
import { syncHotkeyCombosToNative } from "./keyboard.utils";

/** Retry an obsolete result once, but never claim activation during a refresh. */
export const syncCommittedHotkeys = async (
  scope: ReturnType<typeof createLoadedHotkeySyncScope>,
): Promise<boolean> => {
  const attempt = createHotkeySyncAttempt(scope.generation);
  const canRetry = () => !attempt.isCurrent() && scope.shouldSync();
  try {
    attempt.capture();
    const activated = await syncHotkeyCombosToNative(
      scope.shouldSync,
      scope.canContinueLoaded,
      attempt.capture,
    );
    if (activated || !canRetry()) return activated;
  } catch (error) {
    if (!canRetry()) throw error;
  }
  return syncHotkeyCombosToNative(scope.shouldSync, scope.canContinueLoaded);
};
