/**
 * Structured edits and the one resolver that applies them.
 *
 * A rule never mutates text directly. It returns edits against the string it
 * was given, and the resolver decides which of them survive. That separation is
 * what makes an overlap a decision with a reason instead of whichever regex ran
 * last, and it lets a test name the rule that produced a change.
 */
export type LocalEditCategory =
  | "filler"
  | "stutter"
  | "self-correction"
  | "spoken-punctuation"
  | "spoken-form"
  | "spelling"
  | "grammar"
  | "punctuation"
  | "concision"
  | "register"
  | "regional-spelling";

export type LocalEdit = {
  start: number;
  end: number;
  replacement: string;
  ruleId: string;
  category: LocalEditCategory;
  /** Higher wins when two edits overlap. */
  priority: number;
  /** 0 to 1. Higher wins at equal priority. */
  confidence: number;
};

export type LocalEditApplication = {
  text: string;
  applied: readonly LocalEdit[];
};

const isApplicable = (text: string, edit: LocalEdit): boolean => {
  if (!Number.isInteger(edit.start) || !Number.isInteger(edit.end)) {
    return false;
  }
  if (edit.start < 0 || edit.end <= edit.start || edit.end > text.length) {
    return false;
  }
  return text.slice(edit.start, edit.end) !== edit.replacement;
};

const overlaps = (left: LocalEdit, right: LocalEdit): boolean =>
  left.start < right.end && left.end > right.start;

/**
 * Resolve overlaps by priority, then confidence, then position, and apply the
 * survivors from the end so an earlier edit cannot shift a later one.
 *
 * Priority outranks position on purpose. A spelling rule that starts earlier
 * in the sentence must not beat a self-correction that removes the abandoned
 * half of the phrase, because the removed half is what the spelling rule was
 * looking at.
 */
export const applyLocalEdits = (
  text: string,
  edits: readonly LocalEdit[],
): LocalEditApplication => {
  const candidates = edits.filter((edit) => isApplicable(text, edit));
  const ordered = [...candidates].sort(
    (left, right) =>
      right.priority - left.priority ||
      right.confidence - left.confidence ||
      left.start - right.start ||
      right.end - left.end ||
      left.ruleId.localeCompare(right.ruleId),
  );

  const accepted: LocalEdit[] = [];
  for (const edit of ordered) {
    if (accepted.some((existing) => overlaps(existing, edit))) continue;
    accepted.push(edit);
  }
  accepted.sort((left, right) => left.start - right.start);

  let out = text;
  for (let index = accepted.length - 1; index >= 0; index -= 1) {
    const edit = accepted[index];
    out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
  }

  return { text: out, applied: accepted };
};

/**
 * Build one edit from a regex match. Rules use this so every edit carries the
 * same rule identity, category, priority and confidence instead of each rule
 * inventing its own shape.
 */
export const editFromMatch = (
  match: RegExpMatchArray,
  replacement: string,
  meta: Omit<LocalEdit, "start" | "end" | "replacement">,
): LocalEdit | null => {
  if (match.index === undefined) return null;
  return {
    start: match.index,
    end: match.index + match[0].length,
    replacement,
    ...meta,
  };
};
