/**
 * Paces the progress labels the pill draws while it works.
 *
 * The pill paints whatever label it holds last, so a step that finishes in a
 * few milliseconds is replaced before a frame draws it. This holds each label
 * for a readable minimum before a different one may replace it. A clear is
 * never paced, because the pill must stop naming work the moment it ends.
 */

/** The shortest a stage label stays up before a different one replaces it. */
export const STAGE_MIN_VISIBLE_MS = 450;

type Timer = ReturnType<typeof setTimeout>;

export type PillStageSequenceOptions = {
  minVisibleMs?: number;
  now?: () => number;
  setTimer?: (run: () => void, delayMs: number) => Timer;
  clearTimer?: (timer: Timer) => void;
};

export type PillStageSequencer = {
  send: (text: string | null) => void;
};

export const createPillStageSequencer = (
  paint: (text: string | null) => void,
  {
    minVisibleMs = STAGE_MIN_VISIBLE_MS,
    now = () => performance.now(),
    setTimer = (run, delayMs) => setTimeout(run, delayMs),
    clearTimer = (timer) => clearTimeout(timer),
  }: PillStageSequenceOptions = {},
): PillStageSequencer => {
  let shown: string | null = null;
  let shownAt = 0;
  let pending: string | null = null;
  let timer: Timer | null = null;

  const stopTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  const paintNow = (text: string | null) => {
    shown = text;
    shownAt = now();
    paint(text);
  };

  const flush = () => {
    timer = null;
    if (pending !== null) paintNow(pending);
    pending = null;
  };

  const send = (text: string | null) => {
    if (text === null) {
      stopTimer();
      pending = null;
      if (shown !== null) paintNow(null);
      return;
    }
    if (text === shown) {
      if (pending !== null) {
        pending = null;
        stopTimer();
      }
      return;
    }
    if (text === pending) return;
    const remaining = minVisibleMs - (now() - shownAt);
    if (shown === null || remaining <= 0) {
      stopTimer();
      pending = null;
      paintNow(text);
      return;
    }
    pending = text;
    timer ??= setTimer(flush, remaining);
  };

  return { send };
};
