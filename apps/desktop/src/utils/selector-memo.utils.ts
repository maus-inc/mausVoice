/**
 * Cache a pure selector on the identity of the state slices it reads, so its
 * O(N) body runs only when those slices change instead of on every store tick.
 * Zustand re-runs every selector on each update, and recording updates land at
 * audio rate.
 */
export const memoizeSelector = <T, S>(
  select: (state: S) => T,
  readInputs: (state: S) => readonly unknown[],
): ((state: S) => T) => {
  let cached: { inputs: readonly unknown[]; value: T } | null = null;
  return (state) => {
    const inputs = readInputs(state);
    const prev = cached;
    if (
      prev !== null &&
      inputs.length === prev.inputs.length &&
      inputs.every((input, index) => Object.is(input, prev.inputs[index]))
    ) {
      return prev.value;
    }
    const value = select(state);
    cached = { inputs, value };
    return value;
  };
};
