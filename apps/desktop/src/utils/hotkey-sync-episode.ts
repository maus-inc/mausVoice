let notifiedGeneration: number | undefined;
let successRevision = 0;
let successfulGeneration: number | undefined;
const successListeners = new Set<() => void>();

/** Any complete current activation ends the previous automatic failure episode. */
export const recordHotkeySyncSuccess = (generation: number): void => {
  if (notifiedGeneration === generation) notifiedGeneration = undefined;
  successfulGeneration = generation;
  successRevision += 1;
  for (const listener of successListeners) {
    try {
      listener();
    } catch (error) {
      console.error("Failed to update hotkey activation status", error);
    }
  }
};

/** A later complete activation supersedes failures in the same clear generation. */
export const hotkeySyncSuccessRevision = (generation: number): number =>
  successfulGeneration === generation ? successRevision : 0;

export const subscribeToHotkeySyncSuccess = (
  listener: () => void,
): (() => void) => {
  successListeners.add(listener);
  return () => {
    successListeners.delete(listener);
  };
};

export const beginHotkeySyncFailureNotice = (generation: number): boolean => {
  if (notifiedGeneration === generation) return false;
  notifiedGeneration = generation;
  return true;
};
