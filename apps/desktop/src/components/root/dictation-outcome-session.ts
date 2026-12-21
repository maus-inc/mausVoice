/**
 * Which recording owns the pill's terminal outcome.
 *
 * A take can finish long after the recording that produced it. The transcript
 * may be waiting on a provider, a History write may still be in flight, and a
 * failed stop may only report itself once the microphone is already free. In
 * that window the user can start the next dictation, and the pill then shows
 * that recording's Connecting, Recording or Loading state.
 *
 * The pill cannot decide this on its own: outcomes are numbered when they are
 * published, so a late result from an older take carries a newer number than
 * the one already on screen. Only the surface knows which recording a take
 * belongs to, which is what this gate records.
 *
 * One rule fixes the class: an outcome carries the session number it was
 * produced under, and the gate refuses it once a newer recording has taken the
 * pill. Every publish path asks through `owns`, so a new path cannot reintroduce
 * the overwrite by calling the pill send directly.
 */
export type OutcomeSessionGate = {
  /** Takes the pill for a new recording and returns that recording's number. */
  begin: () => number;
  /** The recording that currently owns the pill. */
  current: () => number;
  /**
   * Whether an outcome produced under `session` still owns the pill.
   *
   * A session of zero was never issued by `begin`, so it owns nothing. That
   * keeps a caller which forgot to capture a session from publishing.
   */
  owns: (session: number) => boolean;
};

/**
 * A plain object rather than a class: the surface keeps it in a `useRef`, and
 * methods that close over their own state survive being read off the ref
 * without `this` binding games.
 */
export const createOutcomeSessionGate = (): OutcomeSessionGate => {
  let current = 0;
  return {
    begin: () => {
      current += 1;
      return current;
    },
    current: () => current,
    owns: (session) => session > 0 && session === current,
  };
};
