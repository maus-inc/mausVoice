import type { StreamingFinalizeSettlement } from "@maus-inc/voice-ai";

/**
 * When a recording stops, every live provider has to be told that the audio is
 * over and then actually finish the audio it already has. Stopping to wait on
 * the wrong signal is how the last words of a dictation disappear: the stop
 * path returns whatever text it holds and History records it as a complete
 * transcription.
 *
 * This module owns the numbers and the wording for that handshake so the
 * providers cannot drift apart, and so one test can prove the provider bounds
 * fit inside the application's outer bound.
 */

export type FinalizationSettlement = StreamingFinalizeSettlement;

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
  if (settlement === "not_open") {
    return `${providerLabel} was no longer connected when the recording stopped, so the end of the audio was not sent and the transcript may be missing the last words.`;
  }
  if (settlement === "socket_closed") {
    return `${providerLabel} disconnected before reporting the end of the recording, so the transcript may be missing the last words.`;
  }
  return `${providerLabel} did not report the end of the recording before this app stopped waiting, so the transcript may be missing the last words.`;
};

/**
 * The warning a row carries when the whole finalize step hit the outer bound.
 * The session is hung rather than slow, so this names the failure instead of
 * the provider's missing confirmation.
 */
export const finalizeTimedOutWarning = (timeoutMs: number): string =>
  `Transcription did not finish within ${Math.round(timeoutMs / 1000)} seconds, so this transcript may be missing the last words.`;
