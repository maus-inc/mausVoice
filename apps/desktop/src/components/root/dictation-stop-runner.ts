/**
 * The order a dictation stop runs in.
 *
 * The pill is held from the moment the user stops until the transcript has been
 * inserted, so a second recording cannot overlap the previous take's
 * transcription, polishing or delivery. The ordering rules are:
 *
 * - the stop gate is held from the first line until the last, so a click on the
 *   pill cannot be admitted while the stop is still tearing down;
 * - the take finishes inside the gate: transcription, polishing and insertion
 *   all complete before the pill goes idle and accepts the next recording;
 * - database persistence, History and statistics start after delivery and do
 *   not hold the gate, so the next recording is never waiting on a write;
 * - the gate is released on every path, including a failed capture and a
 *   finalize that throws, because a held gate refuses every later recording.
 *
 * It lives outside the component so the ordering can be executed by a test
 * instead of described to one: the cases in `dictation-stop-runner.test.ts` drive
 * this function with controlled capture, finalize and persistence promises.
 */

/** The part of a captured take this ordering reads. */
export type DictationStopTake = {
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
   * The teardown a take that keeps its surface does instead of retiring.
   *
   * Handed whether the take finished: agent mode keeps its session and its
   * conversation refs for the next turn, but a turn that produced nothing --
   * a filtered hallucination, a provider failure -- has to give them back, or
   * the agent mode stays selected and ordinary dictation is refused until the
   * panel is closed.
   */
  retireSerialSurface: (shouldContinue: boolean) => void;
  /** Finalize the take. The stop waits for it before it opens the gate. */
  runTake: (take: Take) => Promise<Result>;
  /** Report the take's outcome once it has one. */
  reportOutcome: (result: Result) => void;
  /** Report a capture that threw before it produced a take. */
  onCaptureError: (error: unknown) => void;
  /**
   * Report a take whose surface could not be retired.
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
 * Finish a take inside the gate.
 *
 * The take owns the pill until its transcript has been inserted, so the stop
 * waits for it. A finalize that throws still owes the pill the idle the stop
 * asked for -- it is on loading, and this stop is the only thing that can take
 * it back -- and it still owes the gate. Both are paid whichever way the take
 * answered, and the outcome is rethrown afterwards.
 */
const finishTake = async <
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
 * Answers with the take's result, or with `null` when the stop failed before it
 * captured anything.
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

  return finishTake(deps, started.take);
};
