export type TranscriptAccumulator = {
  appendFinal: (text: string) => void;
  setPartial: (text: string) => void;
  text: () => string;
  finalLength: () => number;
  partialLength: () => number;
};

/**
 * Whether `partial` is the unfinished form of `final`, or part of it.
 *
 * Providers deliver a partial while the words are still being revised and then
 * deliver the same words again as a final segment. Keeping both pastes the tail
 * twice, and a stop that lands between the two used to keep a partial that the
 * final had already replaced. `is_final` describes a segment rather than a
 * whole utterance, so a final can also arrive while a later partial is already
 * on screen: only a partial that the final actually contains is dropped.
 *
 * Comparison ignores case, spacing and punctuation on purpose. A final segment
 * re-punctuates and re-cases the same words, and treating that as new text is
 * how duplicated words reached the transcript.
 */
const normalizeForComparison = (text: string): string => {
  // Letters and digits only: punctuation and spacing are what a provider
  // rewrites between a partial and its final, and they carry no words.
  let normalized = "";
  for (const character of text.toLowerCase()) {
    if (/[\p{L}\p{N}]/u.test(character)) normalized += character;
  }
  return normalized;
};

const containsNormalized = (container: string, candidate: string): boolean =>
  container.includes(candidate);

export const createTranscriptAccumulator = (): TranscriptAccumulator => {
  let finalTranscript = "";
  let partialTranscript = "";
  const joinPartial = (): string => {
    if (!partialTranscript) return "";
    return (finalTranscript ? " " : "") + partialTranscript;
  };
  return {
    appendFinal: (text) => {
      finalTranscript = finalTranscript ? `${finalTranscript} ${text}` : text;
      // The final segment replaces the partial it was built from. A partial of
      // a later segment survives, which is why this looks for containment
      // rather than clearing the partial unconditionally.
      const finalTail = text;
      if (
        partialTranscript &&
        containsNormalized(
          normalizeForComparison(finalTail),
          normalizeForComparison(partialTranscript),
        )
      ) {
        partialTranscript = "";
      }
    },
    setPartial: (text) => {
      partialTranscript = text;
    },
    text: () => finalTranscript + joinPartial(),
    finalLength: () => finalTranscript.length,
    partialLength: () => partialTranscript.length,
  };
};
