import type { TranscriptionSessionResult } from "../types/transcription-session.types";
import { finalizeTimedOutWarning } from "./finalization-contract";

/**
 * Whether an error is the stop path's outer bound firing.
 *
 * The stop path wraps the whole finalize in `withTimeout`, which rejects with
 * `<label> timed out after <ms>ms`. Matching it here keeps the expression out
 * of the component that runs the stop.
 */
export const isFinalizeTimeoutError = (error: unknown): boolean =>
  error instanceof Error && /timed out after \d+ms/.test(error.message);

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
