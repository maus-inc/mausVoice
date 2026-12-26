/**
 * The order in which finished utterances are allowed to reach the text field.
 *
 * A dictation stop used to be one indivisible unit: capture ended, the
 * transcript was produced, the text was inserted, and only then did the pill go
 * idle and accept the next recording. The wait for the provider was therefore
 * part of the wait for the microphone, even though the microphone was free the
 * moment `stop_recording` returned.
 *
 * Splitting the two is not a label change. Once capture and finalization are
 * independent, two utterances can be in flight at once, and the only thing they
 * genuinely share is the place their text lands. Inserting out of order would
 * put the first sentence after the second, so the dependency that remains is a
 * sequence, not a lock: every take reserves a delivery slot, its text waits for
 * every slot reserved before it, and nothing else waits for anything.
 *
 * The queue holds no work of its own. A slot is released by the take that
 * reserved it, in `finally`, so a finalize that throws cannot wedge the queue
 * behind a promise nobody resolves.
 */

export type DictationDeliverySlot = {
  /**
   * Resolves when every delivery reserved before this one has finished.
   *
   * A take awaits this before it inserts anything and before it starts its
   * finalize, which keeps both the order of the inserted text and the shape of
   * the provider traffic (one transcription at a time) as they were when the
   * stop was serial.
   */
  barrier: Promise<void>;
  /**
   * Mark this delivery finished and let the next slot proceed.
   *
   * Idempotent: a take releases in `finally`, and an abort path may release the
   * same slot on its way out.
   */
  release: () => void;
  /** True once `release` was called, so a caller can report what it did. */
  isReleased: () => boolean;
};

export type DictationDeliveryQueue = {
  /** Reserve this take's place in the delivery order. */
  reserve: () => DictationDeliverySlot;
  /**
   * The tail of the queue: resolves when every reserved delivery is finished.
   *
   * A strategy takes this at start so its live interim segments cannot overtake
   * an earlier utterance that is still being transcribed or inserted.
   */
  tail: () => Promise<void>;
  /** Deliveries reserved and not yet released. */
  pending: () => number;
};

/**
 * A promise chain rather than a counter: each reservation links its own
 * completion onto the previous tail, so the barrier a take receives is exactly
 * "everything that was already in the queue when I arrived".
 */
export const createDictationDeliveryQueue = (): DictationDeliveryQueue => {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;

  return {
    reserve: () => {
      // Each reservation chains one link onto `tail`. Nothing caps how many
      // takes may be in flight: a stop always takes its audio, so the queue
      // cannot refuse one without dropping a recording the user made. What
      // bounds the chain is time -- every take holds its link only until its
      // finalize returns, and finalization is bounded -- so the links that have
      // settled are collected and nothing accumulates per stop.
      const barrier = tail;
      let settle!: () => void;
      const done = new Promise<void>((resolve) => {
        settle = resolve;
      });
      let released = false;
      pending += 1;
      tail = barrier.then(() => done);
      return {
        barrier,
        isReleased: () => released,
        release: () => {
          if (released) return;
          released = true;
          pending -= 1;
          settle();
        },
      };
    },
    tail: () => tail,
    pending: () => pending,
  };
};

/**
 * Wait for a take's typing to settle, whatever the settle itself does.
 *
 * The promise only says when typing stopped; the transcript's outcome is
 * reported through `persist`, which logs its own failure. Letting a rejection
 * through here would skip the release that follows it, and that release is the
 * next take's place in the insertion order: one failed utterance would then
 * hold every later one behind a slot nobody gives back.
 */
export const settleBeforeRelease = async (
  settles: Promise<unknown> | undefined,
): Promise<void> => {
  if (!settles) return;
  try {
    await settles;
  } catch {
    // `persist` reports the transcript's failure; this wait only orders slots.
  }
};

/**
 * Whether a finished take may still publish an idle to the pill.
 *
 * A take that keeps its place on the pill (a serial one: review-before-insert,
 * agent mode) always may -- it owns the surface it is drawing on. A detached
 * take may only fill a pill no recording holds: publishing during a newer
 * recording would repaint a live take as ready, which reads to the user as a
 * click that was taken and thrown away.
 */
export const shouldPublishTakeIdle = (
  detached: boolean,
  pill: {
    hasActiveTake: boolean;
    activeRecordingMode: string | null;
    /**
     * A standalone abort still owns the idle: its native stop and cleanup have
     * not finished, so the microphone is still held. An idle from a take that
     * finished meanwhile would paint a pill a press cannot use yet.
     */
    teardownOwnsIdle?: boolean;
  },
): boolean => {
  if (pill.teardownOwnsIdle === true) return false;
  return (
    !detached || (!pill.hasActiveTake && pill.activeRecordingMode === null)
  );
};

/** What a stop hands to the queue once its recorder is free. */
export type DetachedFinalizeDecision = {
  mode: "dictate" | "agent";
  /** Review-before-insert holds the pill open by design, so it stays serial. */
  reviewBeforeInsert: boolean;
};

/**
 * Whether a finished take may finalize without the pill still waiting on it.
 *
 * Two cases deliberately stay serial:
 *
 * - Agent mode answers on the pill and keeps its conversation open across
 *   turns (`shouldContinue: true`), so its stop still owns the surface until the
 *   message is sent.
 * - Review-before-insert shows a card the user has to answer, and that card
 *   already blocks a new take. Detaching would release a pill whose only
 *   possible click is refused, which is the defect this whole area exists to
 *   prevent.
 */
export const shouldDetachFinalize = ({
  mode,
  reviewBeforeInsert,
}: DetachedFinalizeDecision): boolean =>
  mode === "dictate" && !reviewBeforeInsert;
