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
