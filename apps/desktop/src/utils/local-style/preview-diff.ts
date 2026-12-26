/**
 * A word-level comparison between a sample and the text the style made of it.
 *
 * The preview exists to answer "what did this style do", and two similar
 * paragraphs do not answer it: the reader has to find the change by eye. This
 * marks the tokens that differ and leaves the rest alone, which is the pattern
 * every writing tool uses for the same question.
 */
export type PreviewDiffKind = "same" | "removed" | "added";

export type PreviewDiffSegment = {
  kind: PreviewDiffKind;
  text: string;
};

export type PreviewDiff = {
  segments: PreviewDiffSegment[];
  /**
   * Consecutive removed and added tokens count once, so replacing one word
   * reads as one change rather than two.
   */
  changes: number;
};

/**
 * Tokens per side the comparison accepts before it gives up and the caller
 * renders plain text. The table is quadratic in the tokens, and the sample is
 * editable, so a pasted page must not stall the panel.
 */
export const PREVIEW_DIFF_TOKEN_LIMIT = 400;

const TOKEN_RE = /\s+|\S+/gu;

const tokenize = (text: string): string[] => text.match(TOKEN_RE) ?? [];

type DiffOp = { kind: PreviewDiffKind; token: string };

/**
 * The part of a token a reader would call the same word.
 *
 * The engine capitalises a sentence start and lands the full stop on the word
 * before it. Marking those as changes buries the change that matters under a
 * strike on nearly every sentence, so case and a trailing sentence mark do not
 * count. Anything else does, because a comma the engine inserted is the spoken
 * punctuation the reader turned on and came here to see.
 */
const isSentenceMark = (char: string): boolean =>
  char === "." || char === "!" || char === "?";

/** The token without the sentence marks the engine lands at its end. */
const stripSentenceMarks = (token: string): string => {
  let end = token.length;
  while (end > 0 && isSentenceMark(token[end - 1])) end -= 1;
  return token.slice(0, end);
};

const comparableToken = (token: string): string =>
  token.trim() === "" ? "" : stripSentenceMarks(token.toLowerCase());

type ComparedTokens = {
  tokens: string[];
  keys: string[];
};

const compareTokens = (text: string): ComparedTokens => {
  const tokens = tokenize(text);
  return { tokens, keys: tokens.map(comparableToken) };
};

const tokensMatch = (
  left: ComparedTokens,
  right: ComparedTokens,
  i: number,
  j: number,
): boolean =>
  left.tokens[i] === right.tokens[j] ||
  (left.keys[i] !== "" && left.keys[i] === right.keys[j]);

/** The longest common subsequence table, filled from the end backwards. */
/** A word match is worth more than a whitespace match, so it wins a tie. */
const matchWeight = (
  left: ComparedTokens,
  right: ComparedTokens,
  i: number,
  j: number,
): number => {
  if (!tokensMatch(left, right, i, j)) return 0;
  return left.tokens[i].trim() === "" ? 1 : 2;
};

const lcsTable = (left: ComparedTokens, right: ComparedTokens): number[][] => {
  const rows = left.tokens.length;
  const columns = right.tokens.length;
  const lcs: number[][] = Array.from({ length: rows + 1 }, () =>
    Array.from<number>({ length: columns + 1 }).fill(0),
  );
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      const weight = matchWeight(left, right, i, j);
      lcs[i][j] =
        weight > 0
          ? lcs[i + 1][j + 1] + weight
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  return lcs;
};

/** The tokens one side still holds once the walk reached the other's end. */
const remainingOps = (
  kind: "removed" | "added",
  tokens: readonly string[],
  from: number,
): DiffOp[] => tokens.slice(from).map((token) => ({ kind, token }));

/**
 * Longest common subsequence over tokens, walked back into an edit script.
 * Tokens, not characters: a word is the unit a reader compares, and comparing
 * characters would mark the inside of every corrected word.
 */
const diffTokens = (left: ComparedTokens, right: ComparedTokens): DiffOp[] => {
  const rows = left.tokens.length;
  const columns = right.tokens.length;
  const lcs = lcsTable(left, right);
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    if (tokensMatch(left, right, i, j)) {
      // The result's spelling wins: a capital and a moved full stop read as
      // the styled text rather than as two edits.
      ops.push({ kind: "same", token: right.tokens[j] });
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      ops.push({ kind: "removed", token: left.tokens[i] });
      i += 1;
    } else {
      ops.push({ kind: "added", token: right.tokens[j] });
      j += 1;
    }
  }
  ops.push(
    ...remainingOps("removed", left.tokens, i),
    ...remainingOps("added", right.tokens, j),
  );
  return ops;
};

const mergeSegments = (
  segments: readonly PreviewDiffSegment[],
): PreviewDiffSegment[] => {
  const merged: PreviewDiffSegment[] = [];
  for (const segment of segments) {
    const last = merged.at(-1);
    if (last?.kind === segment.kind) {
      last.text += segment.text;
    } else {
      merged.push({ ...segment });
    }
  }
  return merged;
};

const mergeOps = (ops: readonly DiffOp[]): PreviewDiffSegment[] =>
  mergeSegments(ops.map((op) => ({ kind: op.kind, text: op.token })));

/**
 * A removed run that held only spaces leaves nothing to strike, and the words
 * around it are already separated by whatever replaced it. It is dropped so the
 * result reads as the styled text with the changes marked, not with an
 * invisible gap where a space used to be.
 */
const dropInvisibleRemovals = (
  segments: readonly PreviewDiffSegment[],
): PreviewDiffSegment[] =>
  mergeSegments(
    segments.filter(
      (segment) => segment.kind !== "removed" || segment.text.trim() !== "",
    ),
  );

/**
 * A run that only moved a space is not a change the reader can see, so it does
 * not count. Anything with a word in it does.
 */
const countChanges = (segments: readonly PreviewDiffSegment[]): number => {
  let changes = 0;
  let insideVisibleChange = false;
  for (const segment of segments) {
    if (segment.kind === "same") {
      insideVisibleChange = false;
      continue;
    }
    if (segment.text.trim() === "") continue;
    if (!insideVisibleChange) changes += 1;
    insideVisibleChange = true;
  }
  return changes;
};

/**
 * The comparison, or `null` when either side is too long to compare cheaply.
 * A `null` is not an error: the caller shows the result without marks.
 */
export const diffPreviewText = (
  original: string,
  result: string,
): PreviewDiff | null => {
  const left = compareTokens(original);
  const right = compareTokens(result);
  if (
    left.tokens.length > PREVIEW_DIFF_TOKEN_LIMIT ||
    right.tokens.length > PREVIEW_DIFF_TOKEN_LIMIT
  ) {
    return null;
  }
  const segments = dropInvisibleRemovals(mergeOps(diffTokens(left, right)));
  return { segments, changes: countChanges(segments) };
};
