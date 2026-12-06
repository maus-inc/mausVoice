/**
 * The gate that keeps a visibly idle pill from rejecting the click it invites.
 *
 * A dictation stop is not over when the transcript has been delivered. The
 * surface still has to tear the session down and open the recording-start gate,
 * and until it does, a start is refused on purpose: the previous session's
 * refs are still being read by the finalize path, so a second recording there
 * would tear down work in flight.
 *
 * The native pill draws its own idle the moment it is told, and a body click
 * reaches the app in every phase, so the frontend is the only thing that can
 * keep the two in step. An idle phase sent before the gate opens therefore
 * leaves the user clicking a pill that looks ready and answers nothing. That
 * ordering is the whole defect, and it lived in every finalization path
 * separately because each of them sent its own `idle`.
 *
 * One rule fixes the class: an idle request made while the gate is held is
 * recorded and published at release, never before it. Every path that ends a
 * recording asks through `requestIdle`, so a new finalization path cannot
 * reintroduce the gap by calling the phase send directly.
 */
export type StopGateIdleDecision = "publish" | "defer";

export type DictationStopGate = {
  /**
   * Close the gate for a stop that has begun.
   *
   * Setting it closed twice changes nothing and must not clear a debt already
   * owed, so a caller does not have to know whether a stop is in flight.
   */
  hold: () => void;
  /**
   * Open the gate.
   *
   * Returns true when an idle request arrived while the gate was held, which
   * tells the caller it still owes the pill an idle phase now that it is open.
   */
  release: () => boolean;
  isHeld: () => boolean;
  /**
   * Decide whether an idle phase may be sent now.
   *
   * `publish` means the gate is open and the caller may send it. `defer` means
   * the request was recorded and the caller must not send anything; `release`
   * reports the debt.
   */
  requestIdle: () => StopGateIdleDecision;
};

/**
 * A plain object rather than a class: the surface keeps it in a `useRef`, and
 * methods that close over their own state survive being read off the ref
 * without `this` binding games.
 */
export const createDictationStopGate = (): DictationStopGate => {
  let held = false;
  let pendingIdle = false;
  return {
    hold: () => {
      // Holding twice is the same request; say so instead of relying on the
      // assignment being harmless.
      if (held) return;
      held = true;
    },
    release: () => {
      held = false;
      const owed = pendingIdle;
      pendingIdle = false;
      return owed;
    },
    isHeld: () => held,
    requestIdle: () => {
      if (!held) return "publish";
      pendingIdle = true;
      return "defer";
    },
  };
};

/**
 * Whether the idle-reconciliation heartbeat may publish an idle phase.
 *
 * The heartbeat exists so a dropped phase IPC heals on a timer. It is the one
 * idle path that runs on its own schedule, which also makes it the one path that
 * can publish into a window nobody opened for it: a standalone abort clears the
 * recording mode before it stops the native stream and cleans the strategy up,
 * so "nothing is recording" is true while that teardown still owns the idle it
 * is about to publish. `teardownOwnsIdle` is that window, counted by the abort
 * itself, and the order the abort documents -- idle last -- is what the
 * heartbeat would otherwise jump.
 */
export const shouldHeartbeatPublishIdle = (input: {
  recordingActive: boolean;
  idleSettled: boolean;
  idleInFlight: boolean;
  teardownOwnsIdle: boolean;
}): boolean =>
  !input.recordingActive &&
  !input.idleSettled &&
  !input.idleInFlight &&
  !input.teardownOwnsIdle;

/**
 * Whether a teardown may publish the idle it owes.
 *
 * A standalone abort gives up its operation before it waits for the native stop
 * and the strategy cleanup, so a recording can be admitted during that wait. The
 * pill then belongs to that recording: publishing idle afterwards would paint a
 * ready pill over a live microphone, and the press it invites is refused by the
 * start guard. The abort's own publication is the only one this decides.
 */
export const shouldAbortPublishIdle = (input: {
  currentOperation: number;
  operationAtAbort: number;
}): boolean => input.currentOperation === input.operationAtAbort;
