import type { StreamingFinalizeSettlement } from "@maus-inc/voice-ai";
import { getIntl } from "../i18n";

/**
 * When a recording stops, every live provider has to be told that the audio is
 * over and then actually finish the audio it already has. Stopping to wait on
 * the wrong signal is how the last words of a dictation disappear: the stop
 * path returns whatever text it holds and History records it as a complete
 * transcription.
 *
 * This module owns the settlements and the wording for that handshake. The
 * numbers live in `finalization-bounds.ts`, so a timeout change starts there;
 * `finalization-contract.test.ts` proves those bounds fit inside the
 * application's outer one.
 */

export type FinalizationSettlement = StreamingFinalizeSettlement;

export const streamingStartupBatchFallbackWarning = (
  providerLabel: string,
): string =>
  getIntl().formatMessage(
    {
      id: "provider_streaming_could_not_start_so_this_recording_used_it",
      defaultMessage:
        "{provider} streaming could not start, so this recording used its batch transcription route.",
    },
    { provider: providerLabel },
  );

export const realtimeBatchRecoveryAttemptWarning = (
  providerLabel: string,
): string =>
  getIntl().formatMessage(
    {
      id: "provider_realtime_did_not_confirm_a_complete_transcript_the",
      defaultMessage:
        "{provider} Realtime did not confirm a complete transcript; the same provider's batch route was tried.",
    },
    { provider: providerLabel },
  );

export const batchRecoveryTimedOutWarning = (providerLabel: string): string =>
  getIntl().formatMessage(
    {
      id: "provider_batch_recovery_exceeded_its_time_budget_any_realtim",
      defaultMessage:
        "{provider} batch recovery exceeded its time budget; any Realtime text is retained.",
    },
    { provider: providerLabel },
  );

export const batchRecoveryFailedWarning = (providerLabel: string): string =>
  getIntl().formatMessage(
    {
      id: "provider_batch_recovery_failed_any_realtime_text_is_retained",
      defaultMessage:
        "{provider} batch recovery failed; any Realtime text is retained.",
    },
    { provider: providerLabel },
  );

export const recoveryTranscriptConflictWarning = (): string =>
  getIntl().formatMessage({
    id: "the_recovered_transcript_differs_from_text_already_inserted",
    defaultMessage:
      "The recovered transcript differs from text already inserted; it was saved in History but not replayed. Use History's copy action if you need to replace the inserted text.",
  });

/** The settlements where the provider never told us it finished the recording. */
export const isUnconfirmedSettlement = (
  settlement: StreamingFinalizeSettlement,
): boolean => settlement !== "confirmed";

/**
 * The warning a row carries when its provider never confirmed the end of the
 * recording. The transcript is kept, because it is the audio the user actually
 * spoke, and the warning is what stops the row claiming the result is complete.
 */
export const unconfirmedFinalizationWarning = (
  providerLabel: string,
  settlement: FinalizationSettlement,
): string => {
  const intl = getIntl();
  if (settlement === "not_open") {
    return intl.formatMessage(
      {
        id: "provider_was_no_longer_connected_when_the_recording_stopped",
        defaultMessage:
          "{provider} was no longer connected when the recording stopped, so the end of the recording could not be confirmed and the transcript may be missing the last words.",
      },
      { provider: providerLabel },
    );
  }
  if (settlement === "socket_closed") {
    return intl.formatMessage(
      {
        id: "provider_disconnected_before_reporting_the_end_of_the_record",
        defaultMessage:
          "{provider} disconnected before reporting the end of the recording, so the transcript may be missing the last words.",
      },
      { provider: providerLabel },
    );
  }
  return intl.formatMessage(
    {
      id: "provider_did_not_report_the_end_of_the_recording_before_this",
      defaultMessage:
        "{provider} did not report the end of the recording before this app stopped waiting, so the transcript may be missing the last words.",
    },
    { provider: providerLabel },
  );
};

/**
 * The warning a row carries when the whole finalize step hit the outer bound.
 * The session is hung rather than slow, so this names the failure instead of
 * the provider's missing confirmation.
 */
export const finalizeTimedOutWarning = (timeoutMs: number): string =>
  getIntl().formatMessage(
    {
      id: "transcription_did_not_finish_within_seconds_seconds_so_this",
      defaultMessage:
        "Transcription did not finish within {seconds} seconds, so this transcript may be missing the last words.",
    },
    { seconds: Math.round(timeoutMs / 1000) },
  );

/**
 * Drops sentence punctuation from the end of a message. The template supplies
 * the period, and a reason that already ends with one would render as `..`.
 * A character scan keeps this linear, which a regular expression with a
 * trailing quantifier is not guaranteed to be.
 */
const stripTrailingPunctuation = (value: string): string => {
  let end = value.length;
  while (end > 0 && ".!?".includes(value[end - 1])) {
    end -= 1;
  }
  return value.slice(0, end);
};

/**
 * The warning a row carries when finalization failed outright rather than
 * running long. The reason is the sidecar's own message, kept to one line and a
 * bounded length so an error payload cannot become the row's visible text.
 */
export const finalizeFailedWarning = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : String(error);
  const reason = stripTrailingPunctuation(raw.split(/\r\n|\r|\n/)[0].trim());
  const capped = reason.length > 240 ? `${reason.slice(0, 237)}...` : reason;
  const intl = getIntl();
  return intl.formatMessage(
    {
      id: "transcription_failed_reason",
      defaultMessage: "Transcription failed: {reason}.",
    },
    {
      reason:
        capped ||
        intl.formatMessage({
          id: "unknown_error",
          defaultMessage: "unknown error",
        }),
    },
  );
};
