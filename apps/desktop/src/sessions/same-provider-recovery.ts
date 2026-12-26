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
import { recoveredTranscriptSuffix } from "./recovered-transcript";
import { raceRecoveryDeadline } from "./recovery-deadline";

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
