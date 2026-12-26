import type { TranscriptionSessionResult } from "../types/transcription-session.types";
import {
  finalizeFailedWarning,
  finalizeTimedOutWarning,
} from "./finalization-contract";

/** The label the stop path gives its own bound, also used to recognise it. */
export const FINALIZE_TIMEOUT_LABEL = "Transcription finalize";

/**
 * Whether an error is the stop path's outer bound firing.
 *
 * The label is part of the test on purpose. A provider error, or a provider's
 * own bound, can carry the same `timed out after <ms>ms` wording, and treating
 * one of those as the outer bound would replace the real failure, and the text
 * it carries, with an empty row that only says this app gave up waiting.
 *
 * The stop path wraps the whole finalize in `withTimeout`, which rejects with
 * `<label> timed out after <ms>ms`. Matching it here keeps the expression out
 * of the component that runs the stop.
 */
export const isFinalizeTimeoutError = (error: unknown): boolean =>
  error instanceof Error &&
  error.message.startsWith(`${FINALIZE_TIMEOUT_LABEL} timed out after `);

/**
 * The result the stop path keeps when finalization exceeded its outer bound.
 *
 * The captured audio is complete, so dropping the whole transcription with the
 * hung call loses a recording the user can still retry. Keeping an empty result
 * with an explicit warning is what turns "nothing happened" into a History row
 * that says the transcript may be short.
 */
export const finalizeTimeoutResult = (
  timeoutMs: number,
): TranscriptionSessionResult => ({
  rawTranscript: null,
  metadata: {},
  warnings: [finalizeTimedOutWarning(timeoutMs)],
});

/**
 * The result the stop path keeps when finalization failed for a reason other
 * than the outer bound: the model would not load, the sidecar returned an error,
 * or inference failed. The audio is complete, so the row is preserved with a
 * warning that names the failure instead of the stop path throwing and losing
 * the recording.
 */
export const finalizeFailedResult = (
  error: unknown,
): TranscriptionSessionResult => ({
  rawTranscript: null,
  metadata: {},
  warnings: [finalizeFailedWarning(error)],
});
