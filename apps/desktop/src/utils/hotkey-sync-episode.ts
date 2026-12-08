let notifiedGeneration: number | undefined;

/** Any complete current activation ends the previous automatic failure episode. */
export const recordHotkeySyncSuccess = (generation: number): void => {
  if (notifiedGeneration === generation) notifiedGeneration = undefined;
};

export const beginHotkeySyncFailureNotice = (generation: number): boolean => {
  if (notifiedGeneration === generation) return false;
  notifiedGeneration = generation;
  return true;
};
