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
 *
 * The debt is cleared when the idle is actually sent, not when the gate opens.
 * A release can hand the idle to a teardown that is still closing the
 * microphone, and that teardown pays it last; clearing at release would forget a
 * phase the pill is still owed.
 */
import type { OverlayPhase } from "../../types/overlay.types";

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
   * Returns true when an idle request arrived while the gate was held and has
   * not been sent yet, which tells the caller it still owes the pill an idle
   * phase now that it is open. The debt survives this call until an idle is
   * actually published, so a caller that hands it to another owner can leave it
   * standing.
   */
  release: () => boolean;
  isHeld: () => boolean;
  /**
   * Decide whether an idle phase may be sent now.
   *
   * `publish` means the gate is open and the caller may send it, and it clears
   * the debt. `defer` means the request was recorded and the caller must not
   * send anything; `release` reports the debt.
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
      return pendingIdle;
    },
    isHeld: () => held,
    requestIdle: () => {
      if (held) {
        pendingIdle = true;
        return "defer";
      }
      pendingIdle = false;
      return "publish";
    },
  };
};

/**
 * What the phase-reconciliation heartbeat needs to know.
 *
 * `intended` is the newest phase the app issued, not the phase the pill last
 * acknowledged: an acknowledgement that arrives after a newer write is ignored,
 * and a newer write that fails leaves the older answer standing. Asking about
 * the newest write is what lets the heartbeat see a drop.
 */
export type HeartbeatPhaseInput = {
  recordingActive: boolean;
  /** The newest phase the app issued, whether or not it reached the pill. */
  intended: OverlayPhase | null;
  /** The newest issued phase is the one the pill acknowledged. */
  settled: boolean;
  /** The newest issued phase has neither landed nor failed yet. */
  inFlight: boolean;
  /** An abort is tearing down and publishes its own idle. */
  teardownOwnsIdle: boolean;
};

/**
 * The phase the reconciliation heartbeat should re-send, or null to wait.
 *
 * The heartbeat exists so a dropped phase IPC heals on a timer, and a drop is
 * not specific to idle: a recording whose phase write failed twice leaves the
 * pill idle for the whole take, which reads as a dead hotkey. It re-sends the
 * newest *issued* phase, not a phase derived from state, so pause and resume
 * have to record their writes in the same bookkeeper.
 *
 * Two limits keep it from repainting a pill nobody opened for it. Idle is only
 * published while nothing is recording, because an abort clears the mode before
 * its teardown ends and the heartbeat must not jump the idle that teardown
 * owes. A non-idle phase is only re-asserted while a recording owns the pill,
 * so a stale intent cannot outlive the take that issued it.
 */
export const resolveHeartbeatPhase = (
  input: HeartbeatPhaseInput,
): OverlayPhase | null => {
  if (input.intended === null) return null;
  if (input.settled || input.inFlight) return null;
  if (input.teardownOwnsIdle) return null;
  if (input.intended === "idle") {
    return input.recordingActive ? null : "idle";
  }
  return input.recordingActive ? input.intended : null;
};

/**
 * Whether a teardown may publish the idle it owes.
 *
 * A standalone abort gives up its operation before it waits for the native stop
 * and the strategy cleanup, so a recording can be admitted during that wait. The
 * pill then belongs to that recording: publishing idle afterwards would paint a
 * ready pill over a live microphone, and the press it invites is refused by the
 * start guard. The abort's own publication is the only one this decides.
 *
 * Ownership is read from the active take rather than from the operation token.
 * The token also moves when the surface is retired, and retirement hands the pill
 * to nobody: a stop that finished first left its idle to this teardown, so
 * treating retirement as a hand-off would lose the phase and leave the pill
 * showing work that has ended.
 */
export const shouldAbortPublishIdle = (input: {
  takeActive: boolean;
}): boolean => !input.takeActive;

/**
 * Whether the release of the stop gate may publish the idle it owes.
 *
 * A teardown that is still closing the microphone owns the pill's idle and
 * publishes it last, so a stop that finished first must leave that phase to the
 * teardown. The debt stays standing in the gate until one of them sends it, and
 * a recording admitted during the teardown takes the pill and owes its own idle.
 */
export const shouldReleasePublishIdle = (input: {
  idleWasHeld: boolean;
  teardownOwnsIdle: boolean;
}): boolean => input.idleWasHeld && !input.teardownOwnsIdle;
