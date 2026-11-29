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
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
};

/**
 * Whether the final segment is the partial's own words written out.
 *
 * A partial is the unfinished form of one segment, so it has to be a whole-word
 * prefix of that segment. Containment anywhere in the final is too loose: a
 * partial `i` for the next utterance matches every final that contains the
 * letter, and a partial that the provider reshaped early in the utterance no
 * longer matches a later final even though the words are the same. Comparing a
 * prefix at the start of the final keeps both cases right, because the final
 * for a partial always begins with the words that partial already showed.
 */
const finalReplacesPartial = (finalText: string, partial: string): boolean => {
  const finalWords = normalizeForComparison(finalText);
  const partialWords = normalizeForComparison(partial);
  if (!partialWords) return false;
  return finalWords.startsWith(partialWords);
};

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
      // a later segment survives, which is why this compares the words rather
      // than clearing the partial unconditionally.
      if (partialTranscript && finalReplacesPartial(text, partialTranscript)) {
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
