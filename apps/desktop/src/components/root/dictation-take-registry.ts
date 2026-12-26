/**
 * The takes that have been captured and are not finished yet.
 *
 * Once a stop releases the pill, the recording is over but the utterance is not:
 * its audio is being transcribed and its text has not been inserted. The cancel
 * shortcut can still arrive in that window, and it has nothing left to abort --
 * the pills and the activation controller are idle. It has to reach the take that
 * owns the audio instead.
 *
 * A take that is cancelled keeps its session (which is asked to stop) and its
 * place in the delivery order (which is given back), but it must not deliver or
 * persist. Giving the slot back at cancel time is what keeps a cancelled
 * utterance from blocking the one recorded after it -- unless this take has
 * already started delivering, in which case the typing it may be in the middle
 * of is exactly what the next take would collide with. That case is left to the
 * take's own `finally`, which gives the slot back after the typing settles.
 */

export type CancellableDictationTake = {
  /** Set by the registry; the take's finalize path checks it before delivering. */
  cancelled: boolean;
  /** Close any streaming callback lease as soon as this take is cancelled. */
  onCancel?: () => void;
  /** Aborts the provider request or the local inference behind the finalize. */
  session: { cancel?: () => void };
  /** This take's place in the delivery order. */
  slot: { release: () => void };
  /**
   * True once the take has passed its delivery barrier and may be typing.
   *
   * Before it, a cancel has nothing left to stop: the take will never deliver,
   * so its slot is given back immediately. After it, this take can hold a native
   * typing session, and giving the slot back now would let the next take type
   * into the same field while this one is still being typed.
   */
  delivering: boolean;
  /**
   * The utterance that produced this take.
   *
   * A cancel prompt names one utterance, and the takes in the registry can
   * belong to several: an older take still finalizing while the user cancels the
   * recording they just made. Cancelling by utterance is what keeps the prompt
   * from discarding words it never asked about. Absent on a caller that does not
   * track utterances, which no production take is.
   */
  utterance?: number;
};

export type DictationTakeRegistry<Take extends CancellableDictationTake> = {
  add: (take: Take) => void;
  remove: (take: Take) => void;
  /**
   * Cancel every unfinished take.
   *
   * Returns how many were cancelled, so a caller can tell "there was nothing
   * left to cancel" from "the cancel landed".
   */
  cancelAll: () => number;
  /**
   * Cancel the unfinished takes that came from one utterance.
   *
   * Returns how many were cancelled, with the same meaning `cancelAll` gives it.
   */
  cancelUtterance: (utterance: number) => number;
  /** Unfinished takes, for a caller that has to report on them. */
  size: () => number;
};

/**
 * Hand a cancel failure to the caller's reporter, and stop there.
 *
 * The slot release and the remaining takes are the reason this function
 * exists: a reporter that throws must not strand either.
 */
const reportCancelError = (
  report: ((error: unknown) => void) | undefined,
  error: unknown,
): void => {
  try {
    report?.(error);
  } catch {
    // Nothing above this could report it, and the release that follows is what
    // keeps the queue moving.
  }
};

export const createDictationTakeRegistry = <
  Take extends CancellableDictationTake,
>(
  onCancelError?: (error: unknown) => void,
  /** Reports how many takes are unfinished, so a shortcut can stay live. */
  onChange?: (size: number) => void,
): DictationTakeRegistry<Take> => {
  const takes = new Set<Take>();
  const report = () => onChange?.(takes.size);
  return {
    add: (take) => {
      takes.add(take);
      report();
    },
    remove: (take) => {
      takes.delete(take);
      report();
    },
    cancelAll: () => cancelMatching(() => true),
    cancelUtterance: (utterance) =>
      cancelMatching((take) => take.utterance === utterance),
    size: () => takes.size,
  };

  /**
   * Cancel the unfinished takes a predicate selects, and report how many.
   *
   * The release below runs for a take this call cancelled even when the session's
   * own cancel threw, and the takes after it are still visited: a slot nobody
   * gives back holds every later delivery.
   */
  function cancelMatching(matches: (take: Take) => boolean): number {
    let cancelled = 0;
    // Iterate the set itself: removing while iterating is well defined, and a
    // copy would only turn a cancel into an allocation per press.
    for (const take of takes) {
      if (!matches(take)) continue;
      // A take that is already cancelled stays in the set until its finalize
      // ends, so counting it again would tell the caller this press reached
      // work it did not touch.
      if (take.cancelled) continue;
      take.cancelled = true;
      try {
        take.onCancel?.();
      } catch (error) {
        reportCancelError(onCancelError, error);
      }
      try {
        take.session.cancel?.();
      } catch (error) {
        // The reporter is a caller's logger. One that throws is a second
        // failure, not a reason to skip the release below or the takes after
        // this one: a slot nobody gives back holds every later delivery, and
        // this take is already marked cancelled, so a retry skips it.
        reportCancelError(onCancelError, error);
      }
      // A take that has not reached its barrier will never type, so its place
      // in the insertion order is free now and every later delivery is waiting
      // on it. A delivering take may have native typing in flight; its own
      // `finally` gives the slot back once that has settled.
      if (!take.delivering) take.slot.release();
      cancelled += 1;
    }
    return cancelled;
  }
};
