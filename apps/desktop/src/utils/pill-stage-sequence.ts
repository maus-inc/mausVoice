/**
 * Paces the progress labels the pill draws while it works.
 *
 * The dictation pipeline announces each step it reaches, and the pill paints
 * whatever label it holds last. A step that finishes in a few milliseconds
 * would otherwise be replaced before a frame draws it, so the pill would show
 * one label for a whole take that ran four. This holds each label on screen for
 * a readable minimum before a different one may replace it.
 *
 * A clear is never paced. The pill must stop naming work the moment the take
 * ends, so the last label keeps only the time the work itself takes.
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
    if (text === shown && pending === null) return;
    const remaining = minVisibleMs - (now() - shownAt);
    if (shown === null || remaining <= 0) {
      stopTimer();
      pending = null;
      paintNow(text);
      return;
    }
    pending = text;
    if (timer === null) timer = setTimer(flush, remaining);
  };

  return { send };
};
