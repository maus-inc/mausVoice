import type {
  RecordingSessionOptions,
  StopRecordingResponse,
  TranscriptionSessionResult,
} from "../types/transcription-session.types";
import type { BatchTranscriptionSession } from "./batch-transcription-session";
import {
  batchRecoveryFailedWarning,
  batchRecoveryTimedOutWarning,
  realtimeBatchRecoveryAttemptWarning,
  recoveryTranscriptConflictWarning,
} from "./finalization-contract";

export type RecoveredSuffix =
  { kind: "emit"; text: string } | { kind: "conflict" } | { kind: "none" };

/**
 * Lines a recovered transcript up with what was already streamed. Returns the
 * part not yet shown, flags a conflict when the recovery does not continue the
 * streamed text, and strips only the recovered transcript's leading horizontal
 * separator so the callback does not paste a second space. Newlines are kept
 * because they can represent intentional spoken structure.
 */
export const recoveredTranscriptSuffix = (
  deliveredInterim: string,
  recoveredTranscript: string,
): RecoveredSuffix => {
  const delivered = deliveredInterim.trimEnd();
  if (!delivered) return { kind: "emit", text: recoveredTranscript };
  if (!recoveredTranscript.startsWith(delivered)) return { kind: "conflict" };
  const suffix = recoveredTranscript
    .slice(delivered.length)
    .replace(/^[ \t]+/u, "");
  return suffix.trim() ? { kind: "emit", text: suffix } : { kind: "none" };
};

export type RecoveryDeadlineOutcome<T> =
  { timedOut: true } | { timedOut: false; value: T };

/**
 * Settles `operation` against a wall-clock deadline and an abort signal, and
 * reports a timeout instead of rejecting when either fires first.
 */
const raceRecoveryDeadline = <T>(
  operation: Promise<T>,
  deadline: number,
  signal: AbortSignal,
): Promise<RecoveryDeadlineOutcome<T>> => {
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let abortHandler: (() => void) | undefined;
  return Promise.race([
    operation.then((value) => ({ timedOut: false as const, value })),
    new Promise<RecoveryDeadlineOutcome<T>>((resolve) => {
      recoveryTimer = setTimeout(
        () => resolve({ timedOut: true }),
        Math.max(0, deadline - performance.now()),
      );
    }),
    new Promise<RecoveryDeadlineOutcome<T>>((resolve) => {
      abortHandler = () => resolve({ timedOut: true });
      if (signal.aborted) abortHandler();
      else signal.addEventListener("abort", abortHandler, { once: true });
    }),
  ]).finally(() => {
    if (recoveryTimer !== undefined) clearTimeout(recoveryTimer);
    if (abortHandler) signal.removeEventListener("abort", abortHandler);
  });
};

export type RecoveryRace<T> =
  | { status: "timed_out" }
  | { status: "cancelled" }
  | { status: "completed"; value: T };

export const runSameProviderRecovery = async (
  fallback: BatchTranscriptionSession,
  {
    audio,
    sampleRate,
    options,
    deadline,
    signal,
    isCurrent,
  }: {
    audio: StopRecordingResponse;
    sampleRate: number;
    options: RecordingSessionOptions;
    deadline: number;
    signal: AbortSignal;
    isCurrent: () => boolean;
  },
): Promise<RecoveryRace<TranscriptionSessionResult>> => {
  const startup = await raceRecoveryDeadline(
    fallback.onRecordingStart(sampleRate, signal, options),
    deadline,
    signal,
  );
  if (!isCurrent()) return { status: "cancelled" };
  if (startup.timedOut) return { status: "timed_out" };

  const recovery = await raceRecoveryDeadline(
    fallback.finalize(audio, options),
    deadline,
    signal,
  );
  if (!isCurrent()) return { status: "cancelled" };
  return recovery.timedOut
    ? { status: "timed_out" }
    : { status: "completed", value: recovery.value };
};

export const composeRecoveryTimeoutResult = (
  streamed: TranscriptionSessionResult,
  providerLabel: string,
): TranscriptionSessionResult => ({
  ...streamed,
  warnings: [
    realtimeBatchRecoveryAttemptWarning(providerLabel),
    batchRecoveryTimedOutWarning(providerLabel),
    ...streamed.warnings,
  ],
});

export const composeRecoveryFailureResult = (
  streamed: TranscriptionSessionResult,
  providerLabel: string,
): TranscriptionSessionResult => ({
  ...streamed,
  warnings: [
    realtimeBatchRecoveryAttemptWarning(providerLabel),
    batchRecoveryFailedWarning(providerLabel),
    ...streamed.warnings,
  ],
});

export const composeRecoveredResult = ({
  streamed,
  recovered,
  providerLabel,
  deliveredInterim,
  deliver,
  recoveredMetadata,
}: {
  streamed: TranscriptionSessionResult;
  recovered: TranscriptionSessionResult;
  providerLabel: string;
  deliveredInterim: string;
  deliver: (text: string) => boolean;
  recoveredMetadata?: Record<string, unknown>;
}): { result: TranscriptionSessionResult; delivered: boolean } => {
  const attemptWarning = realtimeBatchRecoveryAttemptWarning(providerLabel);
  const recoveredTranscript = recovered.rawTranscript?.trim();
  if (!recoveredTranscript) {
    return {
      result: {
        ...streamed,
        warnings: [attemptWarning, ...streamed.warnings, ...recovered.warnings],
      },
      delivered: false,
    };
  }
  const suffix = recoveredTranscriptSuffix(
    deliveredInterim,
    recoveredTranscript,
  );
  const conflict = suffix.kind === "conflict";
  const delivered = suffix.kind === "emit" ? deliver(suffix.text) : false;
  return {
    result: {
      ...recovered,
      metadata: { ...recovered.metadata, ...recoveredMetadata },
      warnings: [
        attemptWarning,
        ...(conflict ? [recoveryTranscriptConflictWarning()] : []),
        ...recovered.warnings,
      ],
    },
    delivered,
  };
};
