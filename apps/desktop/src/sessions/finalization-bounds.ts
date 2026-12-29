/**
 * Bounds for the stop handshake, in milliseconds.
 *
 * The outer bound is the application's last-resort guard in the dictation stop
 * path. Every provider bound sits below it, so a provider that hangs is
 * reported by its own, more specific message before the outer guard fires and
 * the transcript is lost. This module has no imports, so the test that asserts
 * that ordering can also read the constant from the file that defines it.
 *
 * A provider bound only covers the wait after the end-of-stream frame is on the
 * wire. It is not a fixed delay: a confirmed settlement returns as soon as the
 * confirmation arrives, and the bound only decides how long a silent provider
 * is tolerated before the partial transcript is reported as incomplete. Same-
 * provider batch recovery shares the original outer deadline and leaves the
 * recovery return reserve so a recovered or partial result wins the outer race.
 */
export const FINALIZATION_BOUNDS = {
  outerMs: 90_000,
  recoveryReturnReserveMs: 10_000,
  deepgramMs: 10_000,
  assemblyAiMs: 15_000,
  elevenLabsMs: 10_000,
  azureMs: 10_000,
  openAiMs: 10_000,
  geminiMs: 10_000,
  sonioxMs: 10_000,
  speechmaticsMs: 15_000,
  xaiMs: 10_000,
  customWebSocketSendMs: 5_000,
  customWebSocketCompletionMs: 70_000,
  customWebSocketMs: 80_000,
} as const;

/** The longest provider bound, which the outer guard has to stay above. */
export const LONGEST_PROVIDER_FINALIZE_BOUND_MS = Math.max(
  FINALIZATION_BOUNDS.deepgramMs,
  FINALIZATION_BOUNDS.assemblyAiMs,
  FINALIZATION_BOUNDS.elevenLabsMs,
  FINALIZATION_BOUNDS.azureMs,
  FINALIZATION_BOUNDS.openAiMs,
  FINALIZATION_BOUNDS.geminiMs,
  FINALIZATION_BOUNDS.sonioxMs,
  FINALIZATION_BOUNDS.speechmaticsMs,
  FINALIZATION_BOUNDS.xaiMs,
  FINALIZATION_BOUNDS.customWebSocketMs,
);
