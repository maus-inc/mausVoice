let nativeToastGeneration = 0;

/**
 * Mark the current native pill toast as replaced and return its new generation.
 *
 * The pill can deliver a click event after another notification has taken its
 * place. Transient action payloads use this generation to reject that late
 * click without keeping the old notification actionable.
 */
export const advanceNativeToastGeneration = (): number =>
  ++nativeToastGeneration;

export const getNativeToastGeneration = (): number => nativeToastGeneration;
