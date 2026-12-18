/**
 * Session clock that survives wall-clock rollbacks.
 *
 * System time can jump backwards (NTP corrections, manual clock edits). Plain
 * `Date.now()` deadline math then over-suppresses for the size of the jump, so
 * session-scoped deadlines observe samples here and fold every backwards jump
 * into their stored timestamps at the next entry. The clock itself keeps
 * watching after a reset, because a rollback must still reconcile when the
 * session state was just cleared.
 */

export type WallClockTracker = {
  /**
   * Records a wall-clock sample and returns the backwards jump this sample
   * reveals, or zero while the clock only moves forward.
   */
  observe: (nowMs: number) => number;
};

export const createWallClockTracker = (): WallClockTracker => {
  let lastObservedNowMs: number | null = null;

  return {
    observe(nowMs: number): number {
      const jumpMs =
        lastObservedNowMs !== null && nowMs < lastObservedNowMs
          ? lastObservedNowMs - nowMs
          : 0;
      lastObservedNowMs = nowMs;
      return jumpMs;
    },
  };
};
