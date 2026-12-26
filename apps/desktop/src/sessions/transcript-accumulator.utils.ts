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
  if (finalWords.startsWith(partialWords)) return true;
  return isRepairOfSameWords(finalWords, partialWords);
};

/**
 * Whether the commit is the partial's own words, corrected.
 *
 * A provider can revise a word it already showed as a partial: "I scream"
 * becomes "Ice cream." once the next words give it context. That segment is
 * still the partial's own, so keeping the partial would leave the same words in
 * the transcript twice, but the prefix check cannot see it because the
 * correction lands inside the first word.
 *
 * Length is what separates a correction from a different utterance: a repair
 * rewrites the words it had rather than continuing them, so the two forms stay
 * close in length. A commit that is much longer is the same segment carried on
 * (`one two` for `one two three`), and one that shares little is a different
 * utterance that still has words of its own to contribute. Both are kept.
 */
const isRepairOfSameWords = (
  finalWords: string,
  partialWords: string,
): boolean => {
  // A correction rewrites a word or two, so the lengths stay within a couple of
  // characters. `one two` against `one two three` is three characters apart and
  // is a partial still being spoken, not a correction.
  if (Math.abs(finalWords.length - partialWords.length) > 2) return false;
  // The same words in the same order, with the differences counted: a corrected
  // word costs one or two edits, a different sentence costs many. The budget
  // grows with the sentence but stays well under the length gate above, so a
  // rewrite has to be small to count.
  const budget = Math.max(2, Math.floor(partialWords.length / 6));
  return editDistanceAtMost(finalWords, partialWords, budget);
};

/** Whether two strings are within `budget` single-character edits of each other. */
const editDistanceAtMost = (a: string, b: string, budget: number): boolean => {
  // One row of the usual dynamic-programming table is enough, and the early exit
  // keeps a pair of long different sentences from costing a full table.
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(
        (previous[j - 1] ?? 0) + cost,
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
      );
      current[j] = value;
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > budget) return false;
    previous = current;
  }
  return (previous[b.length] ?? Number.POSITIVE_INFINITY) <= budget;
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
