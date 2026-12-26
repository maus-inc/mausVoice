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

/**
 * Resolve overlaps by priority, then confidence, then position. Edit offsets
 * refer to the original text and stay valid because the result is assembled
 * from slices of that text, never by mutating it.
 *
 * Priority outranks position on purpose. A spelling rule that starts earlier
 * in the sentence must not beat a self-correction that removes the abandoned
 * half of the phrase, because the removed half is what the spelling rule was
 * looking at.
 */
export const applyLocalEdits = (
  text: string,
  edits: readonly LocalEdit[],
  confidenceFloor = 0,
): LocalEditApplication => {
  const candidates = edits.filter(
    (edit) => edit.confidence >= confidenceFloor && isApplicable(text, edit),
  );
  const ordered = [...candidates].sort(
    (left, right) =>
      right.priority - left.priority ||
      right.confidence - left.confidence ||
      left.start - right.start ||
      right.end - left.end ||
      left.ruleId.localeCompare(right.ruleId),
  );

  // An occupancy map instead of a scan of every accepted edit. A chunk dense
  // with independent fixes made that scan quadratic, and the pass runs on the
  // main thread: 5,000 edits over 15,000 characters cost 62 ms before this.
  // The map is bounded by the text, so the whole resolution is linear.
  const taken = new Uint8Array(text.length);
  const accepted: LocalEdit[] = [];
  for (const edit of ordered) {
    let clash = false;
    for (let index = edit.start; index < edit.end; index += 1) {
      if (taken[index] === 1) {
        clash = true;
        break;
      }
    }
    if (clash) continue;
    taken.fill(1, edit.start, edit.end);
    accepted.push(edit);
  }
  accepted.sort((left, right) => left.start - right.start);

  // One assembly pass, so a chunk dense with edits costs one copy of the text
  // rather than one per edit.
  let out = "";
  let cursor = 0;
  for (const edit of accepted) {
    out += text.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  out += text.slice(cursor);

  return { text: out, applied: accepted };
};
