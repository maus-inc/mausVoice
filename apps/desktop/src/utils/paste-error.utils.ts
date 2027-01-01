import type { PasteError } from "@maus-inc/desktop-native-apis";

/**
 * Narrows a rejected `paste` command to the error it returns. The command
 * crosses the boundary with a kind and a detail, so callers route on the kind
 * instead of reading the message.
 */
export const asPasteError = (error: unknown): PasteError | null => {
  if (typeof error !== "object" || error === null) return null;
  const kind = (error as { kind?: unknown }).kind;
  return kind === "partial_typing" || kind === "nothing_delivered"
    ? (error as PasteError)
    : null;
};

/**
 * Whether the command stopped after simulated typing had already injected a
 * prefix. Re-sending the text after this kind of failure types the prefix
 * twice, so the caller must report it as delivered rather than retry it.
 */
export const isPartialTypingPaste = (error: unknown): boolean =>
  asPasteError(error)?.kind === "partial_typing";

/** The diagnostic detail of a paste failure, for a log or a tool error. */
export const pasteFailureMessage = (error: unknown): string =>
  asPasteError(error)?.detail ?? String(error);
