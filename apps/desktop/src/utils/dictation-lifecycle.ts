import { getLogger } from "./log.utils";

/**
 * An ordered record of one dictation's lifecycle, so a lost click can be read
 * from the log instead of guessed at.
 *
 * The interesting failures here are pure ordering: the pill recalling its idle,
 * the recording gate opening, a click arriving, a start being admitted, and the
 * previous utterance's History write landing. None of those are visible in a
 * stack trace, and every one of them is invisible in a log that carries a
 * message per function instead of a shared identifier. Each step below therefore
 * carries the same trace id and an offset from the moment the trace began.
 *
 * The steps describe control flow only. Nothing here records audio, transcript
 * text, prompts, provider output or credentials, and a caller must not pass them
 * in a detail: the detail is a short enum such as a mode or an intent.
 */
export type DictationLifecycleEvent =
  | "stop-requested"
  | "native-stopped"
  | "finalization-completed"
  | "idle-requested"
  | "idle-deferred"
  | "idle-published"
  | "stop-gate-released"
  | "finalize-detached"
  | "delivery-barrier-open"
  | "pill-click-received"
  | "pill-click-accepted"
  | "pill-click-rejected"
  | "pill-click-suppressed"
  | "start-requested"
  | "start-admitted"
  | "history-persist-started"
  | "audio-snapshot-saved"
  | "history-row-created"
  | "history-row-registered";

export type DictationLifecycleStep = {
  event: DictationLifecycleEvent;
  /** Milliseconds between the start of the trace and this step. */
  atMs: number;
  detail?: string;
};

export type DictationLifecycleTrace = {
  id: string;
  startedAt: number;
  steps: DictationLifecycleStep[];
};

/**
 * The handle a surface keeps for its whole lifetime. `beginAttempt` starts a new
 * trace per recording, while `trace` hands the current one out so a deferred
 * History write can mark its own progress later without being reattributed to
 * whichever recording is current when it finally runs.
 */
export type DictationLifecycleLog = {
  record: (event: DictationLifecycleEvent, detail?: string) => void;
  /**
   * Start recording attempt bookkeeping.
   *
   * The trace that carried the click into this attempt is reused, because the
   * handoff is the thing being diagnosed. A trace that already admitted a start
   * belongs to the previous recording, so a new one begins here. A start the
   * guard refused did not admit anything, so its trace keeps collecting.
   */
  beginAttempt: () => DictationLifecycleTrace;
  /** The current trace, for a caller that outlives the attempt boundary. */
  trace: () => DictationLifecycleTrace | null;
  /** One line naming every step in order, for a summary or a test oracle. */
  format: () => string;
};

const formatStep = (step: DictationLifecycleStep): string =>
  step.detail === undefined
    ? `${step.event}=${step.atMs}ms`
    : `${step.event}=${step.atMs}ms(${step.detail})`;

export const formatDictationLifecycle = (
  trace: DictationLifecycleTrace | null,
): string =>
  trace === null
    ? "id=none"
    : `id=${trace.id} ${trace.steps.map(formatStep).join(" ")}`;

const hasAdmittedStart = (trace: DictationLifecycleTrace): boolean =>
  trace.steps.some((step) => step.event === "start-admitted");

/**
 * Process-wide, so two surfaces logging at once cannot mint the same id and
 * make one recording's steps look like another's.
 */
let nextTraceNumber = 0;

/**
 * Record one step and write it to the log.
 *
 * A missing trace is not an error: most callers of `storeTranscription` have no
 * stop path behind them, and a diagnostic must never change what the save does.
 */
export const recordDictationLifecycle = (
  trace: DictationLifecycleTrace | null | undefined,
  event: DictationLifecycleEvent,
  detail?: string,
  now: number = performance.now(),
): void => {
  if (!trace) return;
  const step: DictationLifecycleStep = {
    event,
    atMs: Math.max(0, Math.round(now - trace.startedAt)),
    ...(detail === undefined ? {} : { detail }),
  };
  trace.steps.push(step);
  getLogger().verbose(`dictation-lifecycle ${trace.id} ${formatStep(step)}`);
};

export const createDictationLifecycleLog = (
  label = "dictation",
  now: () => number = () => performance.now(),
): DictationLifecycleLog => {
  let current: DictationLifecycleTrace | null = null;
  const begin = (): DictationLifecycleTrace => {
    nextTraceNumber += 1;
    current = {
      id: `${label}-${nextTraceNumber}`,
      startedAt: now(),
      steps: [],
    };
    return current;
  };
  const ensure = (): DictationLifecycleTrace => current ?? begin();
  const beginAttempt = (): DictationLifecycleTrace => {
    if (current !== null && !hasAdmittedStart(current)) return current;
    return begin();
  };
  return {
    beginAttempt,
    record: (event, detail) => {
      recordDictationLifecycle(ensure(), event, detail, now());
    },
    trace: () => current,
    format: () => formatDictationLifecycle(current),
  };
};
