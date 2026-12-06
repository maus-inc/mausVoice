/**
 * The order a dictation stop runs in.
 *
 * A stop used to be one indivisible unit: capture ended, the transcript was
 * produced, the text was inserted, and only then did the pill go idle and
 * accept the next recording. The user therefore waited for the provider to
 * answer before they could speak again, even though the microphone was free the
 * moment the native stop returned.
 *
 * The split is what this file owns. Capture is the part the user waits for; the
 * take that comes out of it may outlive the pill. The ordering rules are:
 *
 * - the stop gate is held from the first line until the last, so a click on the
 *   pill cannot be admitted while the stop is still tearing down;
 * - a take that may detach hands off only after the gate is open and the idle is
 *   published, so the click the pill invites can be honoured;
 * - a serial take (agent mode, review-before-insert) finishes inside the gate,
 *   exactly as every stop did before the split;
 * - the gate is released on every path, including a failed capture and a
 *   finalize that throws, because a held gate refuses every later recording.
 *
 * It lives outside the component so the ordering can be executed by a test
 * instead of described to one: the cases in `dictation-stop-runner.test.ts` drive
 * this function with controlled capture, finalize and persistence promises.
 */

/** The part of a captured take this ordering reads. */
export type DictationStopTake = {
  /** True when the pill was released before this take is finalized. */
  detached: boolean;
  /** True when the take owns the recording surface it was captured from. */
  retiresSurface: boolean;
};

/** A stop's answer, as far as this ordering is concerned. */
export type DictationStopResult = {
  shouldContinue: boolean;
};

export type DictationStopDeps<Take extends DictationStopTake, Result> = {
  /** Hold the gate before anything can be admitted. */
  holdGate: () => void;
  /**
   * Capture, and answer with the take or with the failure the abort path owns.
   *
   * A capture that throws is treated like a failed start: nothing was taken, so
   * the failure surface belongs to the abort path and the gate still closes.
   */
  beginTake: () => Promise<
    { status: "captured"; take: Take } | { status: "failed"; message?: unknown }
  >;
  /** Surface a failed capture and clean up what it acquired. */
  abortFailedStart: (message: unknown) => Promise<void>;
  /** Open the gate, paying any idle it was holding back. */
  releaseGate: () => void;
  /**
   * Ask for idle.
   *
   * Every stop path owes the pill an idle, and asking while the gate is still
   * held is what keeps the phase ordered by the gate rather than by whichever
   * branch happened to ask first. The answer is not awaited: a slow phase write
   * must not delay the gate.
   */
  publishIdle: () => Promise<void>;
  /** Retire the recording surface the take was captured from. */
  retireSurface: () => void;
  /**
   * The teardown a serial take does instead of retiring.
   *
   * Handed whether the take finished: agent mode keeps its session and its
   * conversation refs for the next turn, but a turn that produced nothing --
   * a filtered hallucination, a provider failure -- has to give them back, or
   * the agent mode stays selected and ordinary dictation is refused until the
   * panel is closed.
   */
  retireSerialSurface: (shouldContinue: boolean) => void;
  /** Finalize the take. For a detached take this is not awaited by the stop. */
  runTake: (take: Take) => Promise<Result>;
  /** Report the take's outcome once it has one. */
  reportOutcome: (result: Result) => void;
  /** Record that the take was handed off rather than finalized in the gate. */
  onDetachedHandoff: () => void;
  /** Report a detached take that failed after the pill had already moved on. */
  onDetachedError: (error: unknown) => void;
  /** Report a capture that threw before it produced a take. */
  onCaptureError: (error: unknown) => void;
  /**
   * Report a detached take whose surface could not be retired.
   *
   * Retirement is bookkeeping the take no longer needs, so its failure is
   * reported and nothing else changes: the gate below still opens and the take
   * still runs, because the words are already spoken.
   */
  onRetireError: (error: unknown) => void;
};

/**
 * Capture the take this stop will run, or the failure the abort path owns.
 *
 * A capture that throws is treated like a failed start: nothing was taken, so
 * the failure surface belongs to the abort path, and the gate still closes.
 */
const captureTake = async <Take extends DictationStopTake, Result>(
  deps: DictationStopDeps<Take, Result>,
): Promise<
  { status: "captured"; take: Take } | { status: "failed"; message?: unknown }
> => {
  try {
    return await deps.beginTake();
  } catch (error) {
    deps.onCaptureError(error);
    return { status: "failed", message: error };
  }
};

/** Close a stop that never captured anything. */
const closeFailedStop = async <Take extends DictationStopTake, Result>(
  deps: DictationStopDeps<Take, Result>,
  message: unknown,
): Promise<null> => {
  try {
    await deps.abortFailedStart(message);
  } finally {
    deps.releaseGate();
  }
  return null;
};

/**
 * Hand a detached take off, and let it finish without the pill waiting.
 *
 * The microphone is free and the take owns everything it still needs, so the
 * pill can accept the next recording while this one is transcribed. Retirement
 * runs first, while the gate is held, and the gate opens after it whatever it
 * did: a held gate refuses every later recording, and a skipped idle leaves the
 * pill on loading.
 */
const handOffDetached = <Take extends DictationStopTake, Result>(
  deps: DictationStopDeps<Take, Result>,
  take: Take,
): null => {
  try {
    deps.retireSurface();
  } catch (error) {
    // A retirement that throws must not take the pill or the take with it.
    deps.onRetireError(error);
  } finally {
    void deps.publishIdle();
    deps.releaseGate();
  }
  deps.onDetachedHandoff();
  void deps
    .runTake(take)
    .then(deps.reportOutcome)
    .catch((error: unknown) => deps.onDetachedError(error));
  return null;
};

/**
 * Finish a serial take inside the gate.
 *
 * Agent mode answers on the pill and keeps its conversation open, and
 * review-before-insert holds the pill by design. Both still finish inside the
 * stop gate, exactly as they did before the split. A finalize that throws still
 * owes the pill the idle the stop asked for -- it is on loading, and this stop is
 * the only thing that can take it back -- and it still owes the gate. Both are
 * paid whichever way the take answered, and the outcome is rethrown afterwards.
 */
const finishSerialTake = async <
  Take extends DictationStopTake,
  Result extends DictationStopResult,
>(
  deps: DictationStopDeps<Take, Result>,
  take: Take,
): Promise<Result> => {
  const outcome = await deps.runTake(take).then(
    (result) => ({ ok: true as const, result }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  try {
    if (outcome.ok) {
      // A retirement that throws is the surface's problem, not this stop's: the
      // take already delivered, and the pill is still on loading. Letting the
      // throw reach the `finally` would release the gate without the idle it is
      // owed, leaving a pill that shows a stop in progress forever.
      try {
        if (take.retiresSurface) {
          deps.retireSurface();
        } else {
          deps.retireSerialSurface(outcome.result.shouldContinue);
        }
      } catch (error) {
        deps.onRetireError(error);
      }
    }
    // See `publishIdle`: asking here, while the gate is still held, keeps the
    // phase ordered by the gate.
    void deps.publishIdle();
  } finally {
    deps.releaseGate();
  }
  if (!outcome.ok) throw outcome.error;
  deps.reportOutcome(outcome.result);
  return outcome.result;
};

/**
 * Run one stop, from the gate hold to the idle it owes the pill.
 *
 * Answers with the take's result when the stop finalized inside the gate, and
 * with `null` when it handed the take off or failed before capturing anything.
 */
export const runDictationStop = async <
  Take extends DictationStopTake,
  Result extends DictationStopResult,
>(
  deps: DictationStopDeps<Take, Result>,
): Promise<Result | null> => {
  deps.holdGate();

  const started = await captureTake(deps);
  if (started.status === "failed") {
    // Nothing was captured, so there is no take to hand off: the abort path owns
    // the failure surface, and the gate closes this stop either way.
    return closeFailedStop(deps, started.message);
  }

  const { take } = started;
  return take.detached
    ? handOffDetached(deps, take)
    : finishSerialTake(deps, take);
};
