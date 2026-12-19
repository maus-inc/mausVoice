/**
 * Spans a correction rule must not rewrite.
 *
 * A deterministic engine earns trust by leaving the things a speaker cannot
 * afford to lose alone: addresses, paths, code, quoted text, numbers, and the
 * names in the user's dictionary. Every rule asks this module before it edits.
 * A specific, unambiguous rule such as self-correction is allowed to overlap a
 * span, because dropping the abandoned half of a correction is the whole point
 * of that rule.
 */
import {
  dictionaryTermPattern,
  stripTrailingCharacters,
} from "@maus-inc/utilities";
import { pointAt, pointBefore } from "../../utils/code-point.utils";
import {
  EMAIL_LOCAL_CHAR,
  EMAIL_LOCAL_START_CHAR,
} from "../../utils/inverse-text-normalization.utils";

export type ProtectedSpanKind =
  | "url"
  | "email"
  | "code"
  | "file-path"
  | "quoted"
  | "number"
  | "identifier"
  | "handle"
  | "checkbox"
  | "dictionary";

export type ProtectedSpan = {
  start: number;
  end: number;
  /**
   * Every kind that covers the range. Overlapping matches merge into one range,
   * so a dictionary term inside an identifier keeps its own kind instead of
   * being relabelled by whichever match happened to sort first.
   */
  kinds: ProtectedSpanKind[];
};

type ProtectedPattern = {
  kind: ProtectedSpanKind;
  pattern?: RegExp;
  /** A finder for a rule whose shape a single pass can decide, but a regex cannot. */
  find?: (text: string) => ReadonlyArray<{ start: number; end: number }>;
};

// The local part may hold every RFC 5322 atext character, so `recieve=dev@`
// is one address rather than a bare domain after the sign. The apostrophe is
// common in names, so `o'brien@example.com` stays one address too.
// A decomposed letter is a base plus combining marks, so a mark continues the
// address; without it the span stopped at the accent and the tail was free to
// be corrected.
const EMAIL_DOMAIN_CHAR = /[\p{L}\p{N}\p{M}-]/u;

/**
 * Where the domain that starts at `from` ends, or null when it is not one. A
 * domain needs at least two labels, and it ends on the last character that is
 * not a hyphen, because the address has to end on a word character.
 */
const domainEnd = (text: string, from: number): number | null => {
  let cursor = from;
  let labels = 0;
  let lastEnd = -1;
  for (;;) {
    let raw = cursor;
    while (raw < text.length) {
      const point = pointAt(text, raw);
      if (!EMAIL_DOMAIN_CHAR.test(point.char)) break;
      raw += point.width;
    }
    // An empty label ends the domain, so a trailing dot is not part of it.
    if (raw === cursor) break;
    labels += 1;
    let word = raw;
    while (word > cursor && text.charAt(word - 1) === "-") word -= 1;
    lastEnd = word;
    if (text.charAt(raw) !== ".") break;
    cursor = raw + 1;
  }
  return labels >= 2 ? lastEnd : null;
};

/**
 * Email addresses, found with a scan anchored on each `@`.
 *
 * An address is `<local part>@<label>.<label>`, and each half stops at a
 * character it cannot hold, so one pass from the `@` decides it. The pattern
 * this replaces had to try every start in a run of dots, because a dot also
 * ends a word there, and every failed start scanned the rest of the run.
 */
const emailSpans = (
  text: string,
): ReadonlyArray<{ start: number; end: number }> => {
  const spans: Array<{ start: number; end: number }> = [];
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    let start = at;
    while (start > 0) {
      const point = pointBefore(text, start);
      if (!EMAIL_LOCAL_CHAR.test(point.char)) break;
      start = point.start;
    }
    // A local part opens on a word character, so a leading dot or sign is not
    // part of the address.
    while (start < at) {
      const point = pointAt(text, start);
      if (EMAIL_LOCAL_START_CHAR.test(point.char)) break;
      start += point.width;
    }
    const end = domainEnd(text, at + 1);
    if (start < at && end !== null) spans.push({ start, end });
  }
  return spans;
};

/** A quote opens a phrase only after whitespace or an opening bracket. */
const QUOTE_OPENS_AFTER = /[\s([{"“‘]/u;
/** A quote closes a phrase only before whitespace, punctuation or the end. */
const QUOTE_CLOSES_BEFORE = /[\s.,!?;:)\]}”’]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * Single-quoted phrases, found with one forward scan.
 *
 * A quote opens a phrase only at a word start, so a possessive or a contraction
 * is left to the grammar rules. A quote inside the phrase is an apostrophe when
 * a letter follows it, and the phrase closes at a quote that whitespace,
 * punctuation or the end of the text follows. As one regex, the body and the
 * closing quote could match the same characters, so the engine retried every
 * apostrophe it later rejected, which is super-linear on a run of quotes. The
 * scan decides each quote once.
 */
const opensPhrase = (text: string, index: number): boolean =>
  index === 0 || QUOTE_OPENS_AFTER.test(text.charAt(index - 1));

const closesPhrase = (next: string): boolean =>
  next === "" || QUOTE_CLOSES_BEFORE.test(next);

const singleQuotedSpans = (
  text: string,
): ReadonlyArray<{ start: number; end: number }> => {
  const spans: Array<{ start: number; end: number }> = [];
  let open = -1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    const next = text.charAt(index + 1);
    if (char === "\n") {
      open = -1;
      continue;
    }
    if (char !== "'") continue;
    if (open === -1) {
      if (opensPhrase(text, index)) open = index;
      continue;
    }
    // A quote behind a backslash is escaped and belongs to the passage, and a
    // quote with a letter or digit after it is an apostrophe inside the
    // phrase, as in "don't", so either way the phrase carries on.
    if (isEscapedQuote(text, index) || LETTER_OR_DIGIT.test(next)) {
      continue;
    }
    if (closesPhrase(next)) spans.push({ start: open, end: index + 1 });
    open = -1;
  }
  return spans;
};

/** A quote is escaped when an odd run of backslashes precedes it. */
const isEscapedQuote = (text: string, index: number): boolean => {
  let backslashes = 0;
  for (
    let cursor = index - 1;
    cursor >= 0 && text.charAt(cursor) === "\\";
    cursor -= 1
  ) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
};

/** Longest first, so a short extension never shadows a longer one. */
const FILE_EXTENSIONS = [
  "html",
  "json",
  "scss",
  "toml",
  "yaml",
  "cpp",
  "css",
  "hpp",
  "jsx",
  "php",
  "sql",
  "tsx",
  "txt",
  "yml",
  "cc",
  "cs",
  "go",
  "js",
  "md",
  "py",
  "rb",
  "rs",
  "sh",
  "ts",
  "c",
  "h",
];

/**
 * An inline code span. The formatter and the corrections both have to agree on
 * what one is, so the source lives here and the engine builds its own regex.
 */
export const INLINE_CODE_SOURCE = "`[^`]+`";

const INLINE_CODE_SPAN_RE = new RegExp(INLINE_CODE_SOURCE, "gu");
const FENCED_CODE_RE = /```[\s\S]*?```/gu;

/**
 * Inline code spans outside every fenced block. A fence's backticks pair with a
 * later prose backtick, so the fenced ranges are blanked first and the offsets
 * stay those of the original text.
 */
const inlineCodeSpansOutsideFences = (
  text: string,
): { start: number; end: number }[] => {
  const fences = Array.from(text.matchAll(FENCED_CODE_RE), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
  let masked = text;
  if (fences.length > 0) {
    const chars = text.split("");
    for (const fence of fences) {
      for (let index = fence.start; index < fence.end; index += 1) {
        chars[index] = " ";
      }
    }
    masked = chars.join("");
  }
  return Array.from(masked.matchAll(INLINE_CODE_SPAN_RE), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
};

/**
 * Run a transform over text whose inline spans are masked as single words, then
 * put the spans back byte for byte. A pass that splits sentences, cuts chunks on
 * whitespace or rewrites words would otherwise reach inside a span, and a cut
 * between its backticks leaves two halves neither pass recognises as code.
 */
export const withMaskedInlineCode = (
  text: string,
  transform: (
    masked: string,
    maskedSpans: ReadonlyArray<{ start: number; end: number }>,
  ) => string,
): string => {
  const ranges = inlineCodeSpansOutsideFences(text);
  if (ranges.length === 0) return transform(text, []);
  const spans = ranges.map((range) => text.slice(range.start, range.end));
  // A prefix the input does not already hold keeps a dictated "zzmask0zz" out
  // of the restore, which would otherwise swap in a span the speaker never
  // wrote and lose the word they did. The restore matches without regard to
  // case, so the search for a free prefix has to ignore it too.
  let prefix = "zzmask";
  const lowerText = text.toLowerCase();
  while (lowerText.includes(prefix)) prefix = `${prefix}x`;
  let maskIndex = 0;
  let masked = "";
  let cursor = 0;
  for (const range of ranges) {
    masked += text.slice(cursor, range.start) + `${prefix}${maskIndex++}zz`;
    cursor = range.end;
  }
  masked += text.slice(cursor);
  // The mask is a word the formatter may reflow. A transform that cuts long
  // input on a size cap needs the ranges so a cut cannot land inside one and
  // leave two halves that no longer restore.
  const maskedSpans = Array.from(
    masked.matchAll(new RegExp(String.raw`${prefix}\d+zz`, "giu")),
    (match) => ({
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
    }),
  );
  return transform(masked, maskedSpans).replace(
    new RegExp(String.raw`${prefix}(\d+)zz`, "giu"),
    (mask, digits: string) => spans[Number(digits)] ?? mask,
  );
};

// Unicode letters and digits, so a name like `recieve-é.ts` is protected too.
const NAME_BODY = String.raw`\p{L}\p{N}_\-`;
const NAME_CHAR = `${NAME_BODY}.`;
const NOT_NAME_CHAR_BEFORE = `(?<![${NAME_CHAR}])`;

// Words that open a sentence rather than continue a folder name.
const PATH_STOP_WORDS = String.raw`(?:Next|Then|Now|So|But|Also|Finally|Please|And|Or|The|This|That|These|Those|We|I|You|He|She|They|It|If|When)\b`;

const FILENAME_RE = new RegExp(
  // A sentence may end right after a filename, so a dot followed by anything
  // that does not continue a name closes it. A dot that does continue one, as
  // in `notes.ts.bak`, leaves the name whole and unprotected by extension.
  String.raw`${NOT_NAME_CHAR_BEFORE}[${NAME_CHAR}]+\.(?:${FILE_EXTENSIONS.join("|")})(?![${NAME_BODY}]|\.(?=[${NAME_CHAR}]))`,
  // Case-insensitive: a dictated `recieve.TS` is one filename, and a
  // case-sensitive list left the name open to spelling correction.
  "giu",
);

const PROTECTED_PATTERNS: ReadonlyArray<ProtectedPattern> = [
  // An apostrophe is a legal URL character, so it continues the address when a
  // letter or digit follows it, as in `/it's/recieve`. Excluded outright, it
  // ended the span and left the rest of the path open to the spelling rules;
  // allowed before punctuation, it swallowed the quote that closes a pasted
  // address and the prose after it.
  {
    kind: "url",
    pattern: /\bhttps?:\/\/(?:[^\s<>"'`]|'(?=[\p{L}\p{N}&=/?#%]))+/giu,
  },
  {
    kind: "url",
    pattern: /\bwww\.(?:[^\s<>"'`]|'(?=[\p{L}\p{N}&=/?#%]))+/giu,
  },
  { kind: "email", find: emailSpans },
  { kind: "code", pattern: /```[\s\S]*?```/gu },
  { kind: "code", find: inlineCodeSpansOutsideFences },
  // No length cap. A quoted passage longer than the cap was left to the
  // spelling and grammar rules, which rewrote words the speaker quoted. The
  // dictation itself is bounded, so the quote cannot run away. An escaped
  // quote is part of the passage rather than its end, so the words after it
  // stay protected; a stray backslash before the closing quote widens the span
  // instead, and leaving quoted words alone is the lesser failure.
  { kind: "quoted", pattern: /"(?:[^"\\\n]|\\.)+"/gu },
  // The opening mark is excluded from the body too, so a run of opening marks
  // does not give the engine a start whose scan runs to the end of the text.
  { kind: "quoted", pattern: /“[^“”\n]+”/gu },
  // A single-quoted phrase counts only when the opening quote starts a word,
  // so possessives and contractions are left to the grammar rules. A quote
  // inside the phrase is an apostrophe when a letter follows it, as in
  // "don't", so the phrase still closes at a quote that a space or the end of
  // the text follows.
  { kind: "quoted", find: singleQuotedSpans },
  {
    kind: "file-path",
    // A segment may carry a space before a capitalised word, which is how a
    // folder like "My Documents" appears. A word that opens a sentence ends the
    // match instead, so prose after a path stays outside it.
    pattern: new RegExp(
      String.raw`(?:[\p{L}]:\\[^\s"'\x60]+|/(?:[${NAME_CHAR}]+(?: (?!${PATH_STOP_WORDS})[\p{Lu}][${NAME_CHAR}]*)*/)+[${NAME_CHAR}]+(?: (?!${PATH_STOP_WORDS})[\p{Lu}][${NAME_CHAR}]*)*)`,
      "gu",
    ),
  },
  {
    kind: "file-path",
    // A one-segment absolute path such as `/tmp`, which the nested pattern
    // above cannot match. The lookarounds keep it to a path that starts a
    // token, so "and/or" and "24/7" stay prose.
    pattern: new RegExp(
      String.raw`(?<![${NAME_CHAR}])\/[${NAME_CHAR}]+(?![${NAME_CHAR}/])`,
      "gu",
    ),
  },
  { kind: "file-path", pattern: FILENAME_RE },
  {
    kind: "number",
    pattern: /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s?[ap]\.?m\.?)?\b/giu,
  },
  { kind: "number", pattern: /\b\d{4}-\d{2}-\d{2}\b/gu },
  { kind: "number", pattern: /\$\d[\d,]*(?:\.\d+)?/gu },
  {
    kind: "number",
    pattern: /\b\d[\d,]*(?:\.\d+)?(?:%|st|nd|rd|th)?\b/gu,
  },
  { kind: "identifier", pattern: /\b[A-Z]{2,}s?\b/gu },
  {
    kind: "identifier",
    pattern: /\b[\p{L}\p{N}_]*\p{Ll}\p{Lu}[\p{L}\p{N}_]*\b/gu,
  },
  {
    kind: "identifier",
    pattern: /\b[\p{L}\p{N}]+(?:_[\p{L}\p{N}]+)+\b/gu,
  },
  { kind: "identifier", pattern: /\bv?\d+\.\d+(?:\.\d+)*\b/gu },
  { kind: "handle", pattern: /[@#][\p{L}\p{N}_-]{2,}/gu },
  { kind: "checkbox", pattern: /\[[ xX]\]/gu },
];

// A URL or a path can end a sentence, and the final dot, comma or question
// mark belongs to the sentence rather than to the span. Keeping it inside the
// span hid the terminator from the boundary pass and let a cue word add a
// second dot.
const TRAILING_PUNCTUATION = ".,;:!?";

const TRIM_TRAILING_PUNCTUATION_KINDS: ReadonlySet<ProtectedSpanKind> =
  new Set<ProtectedSpanKind>(["url", "file-path"]);

type TermTrieNode = {
  readonly next: Map<string, TermTrieNode>;
  /** Whether a term ends here, so the walk reports a span at this depth. */
  terminal: boolean;
};

// A combining mark continues the word it follows, so a term does not end
// inside a decomposed accented letter.
const WORD_CODE_UNIT = /[\p{L}\p{N}\p{M}]/u;

const isWordCodeUnit = (char: string | undefined): boolean =>
  char !== undefined && WORD_CODE_UNIT.test(char);

/**
 * One lower-case code unit for the walk, or "" when the character does not fold
 * to a single unit. Such a character cannot take part in a simple case-folded
 * match, and an empty edge never exists, so the walk stops there.
 */
const foldedCodeUnit = (char: string | undefined): string => {
  if (char === undefined) return "";
  const folded = char.toLowerCase();
  if (folded.length !== 1) return "";
  // Characters that fold to themselves here but not under the regex `i` flag.
  // Greek writes the same letter as a final sigma at the end of a word, and the
  // long s matches a plain s in a case-insensitive pattern. Sharing one edge
  // keeps a term matching either spelling, which the boundary regex already
  // treats as equal.
  if (folded === "\u03C2") return "\u03C3";
  if (folded === "\u017F") return "s";
  return folded;
};

const emptyTrieNode = (): TermTrieNode => ({
  next: new Map(),
  terminal: false,
});

type TermTrie = {
  readonly root: TermTrieNode;
  /**
   * Terms the fold cannot represent, because one of their characters lowercases
   * to more than one code unit (`İ`) or is a surrogate pair (`𐐀`). They are
   * matched by pattern instead, since the trie's edges are single units.
   */
  readonly patterns: readonly RegExp[];
};

/**
 * The whole vocabulary as a trie, built once per vocabulary. One walk over the
 * text finds every term, so a large vocabulary no longer costs one full scan of
 * the chunk per term.
 */
const buildTermTrie = (terms: readonly string[]): TermTrie => {
  const root = emptyTrieNode();
  const patterns: RegExp[] = [];
  for (const term of terms) {
    if (term.length < 2) continue;
    let node = root;
    let usable = true;
    for (const char of term) {
      const folded = foldedCodeUnit(char);
      if (folded === "") {
        usable = false;
        break;
      }
      let next = node.next.get(folded);
      if (!next) {
        next = emptyTrieNode();
        node.next.set(folded, next);
      }
      node = next;
    }
    if (!usable) {
      patterns.push(dictionaryTermPattern(term));
      continue;
    }
    if (node !== root) node.terminal = true;
  }
  return { root, patterns };
};

let cachedTermKey: string | null = null;
let cachedTermTrie: TermTrie | null = null;

const termTrieFor = (terms: readonly string[]): TermTrie | null => {
  const usable = terms.filter((term) => term.length >= 2);
  if (usable.length === 0) return null;
  const key = JSON.stringify(usable);
  if (cachedTermKey === key && cachedTermTrie) return cachedTermTrie;
  const trie = buildTermTrie(usable);
  cachedTermKey = key;
  cachedTermTrie = trie;
  return trie;
};

/** Every term that starts at `start`, which the caller knows is a word start. */
const collectTermSpansAt = (
  text: string,
  root: TermTrieNode,
  start: number,
  out: ProtectedSpan[],
): void => {
  let node = root;
  let index = start;
  while (index < text.length) {
    const folded = foldedCodeUnit(text[index]);
    if (folded === "") return;
    const next = node.next.get(folded);
    if (!next) return;
    node = next;
    index += 1;
    if (node.terminal && !isWordCodeUnit(text[index])) {
      out.push({ start, end: index, kinds: ["dictionary"] });
    }
  }
};

export const dictionaryTermSpans = (
  text: string,
  terms: readonly string[],
): ProtectedSpan[] => {
  const trie = termTrieFor(terms);
  if (trie === null) return [];
  const spans: ProtectedSpan[] = [];
  for (let start = 0; start < text.length; start += 1) {
    // A term starts where a word starts, which is what the boundary lookarounds
    // the trie replaced tested.
    if (isWordCodeUnit(text[start - 1])) continue;
    collectTermSpansAt(text, trie.root, start, spans);
  }
  for (const pattern of trie.patterns) {
    // The pattern owns the boundary rule for these terms, so the walk above
    // cannot stand in for it.
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0;
      spans.push({
        start,
        end: start + match[0].length,
        kinds: ["dictionary"],
      });
    }
  }
  return spans;
};

const mergeSpans = (spans: ProtectedSpan[]): ProtectedSpan[] => {
  if (spans.length <= 1) return spans;
  const sorted = [...spans].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  const merged: ProtectedSpan[] = [{ ...sorted[0] }];
  for (const span of sorted.slice(1)) {
    const last = merged.at(-1);
    if (!last) break;
    if (span.start <= last.end) {
      last.end = Math.max(last.end, span.end);
      last.kinds = [...new Set([...last.kinds, ...span.kinds])];
      continue;
    }
    merged.push({ ...span });
  }
  return merged;
};

/** The spans one pattern or finder contributes to `text`. */
const patternSpans = (
  text: string,
  { kind, pattern, find }: ProtectedPattern,
): ProtectedSpan[] => {
  if (find) {
    return find(text).map((range) => ({ ...range, kinds: [kind] }));
  }
  if (!pattern) return [];
  const spans: ProtectedSpan[] = [];
  for (const match of text.matchAll(pattern)) {
    if (match.index === undefined) continue;
    const matched = TRIM_TRAILING_PUNCTUATION_KINDS.has(kind)
      ? stripTrailingCharacters(match[0], TRAILING_PUNCTUATION)
      : match[0];
    if (!matched) continue;
    spans.push({
      start: match.index,
      end: match.index + matched.length,
      kinds: [kind],
    });
  }
  return spans;
};

/**
 * Every span in `text` that a generic correction must leave alone.
 *
 * Dictionary terms are included so a user's canonical spelling is never
 * rewritten by a spelling or grammar rule. The dictionary casing pass runs
 * after every correction and is the one thing allowed to touch them.
 */
export const findProtectedSpans = (
  text: string,
  dictionaryTerms: readonly string[] = [],
): ProtectedSpan[] => {
  if (!text) return [];
  const spans: ProtectedSpan[] = [];
  for (const entry of PROTECTED_PATTERNS) {
    spans.push(...patternSpans(text, entry));
  }
  spans.push(...dictionaryTermSpans(text, dictionaryTerms));
  return mergeSpans(spans);
};

/** Index of the first span that ends after `start`, or `spans.length`. */
const firstSpanEndingAfter = (
  start: number,
  spans: readonly ProtectedSpan[],
): number => {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (spans[middle].end > start) high = middle;
    else low = middle + 1;
  }
  return low;
};

/**
 * Whether any span that touches `[start, end)` matches `predicate`. The spans
 * are sorted and merged, so the first candidate is a binary search away and the
 * walk stops at the first span that starts at or after `end`. A range can cover
 * more than one span, so every candidate is visited rather than only the last.
 */
const anySpanOverlapping = (
  start: number,
  end: number,
  spans: readonly ProtectedSpan[],
  predicate: (span: ProtectedSpan) => boolean,
): boolean => {
  for (
    let index = firstSpanEndingAfter(start, spans);
    index < spans.length;
    index += 1
  ) {
    const span = spans[index];
    if (span.start >= end) return false;
    if (predicate(span)) return true;
  }
  return false;
};

/**
 * Whether `[start, end)` touches a protected span. Half-open, so a rule that
 * ends exactly where a span starts is allowed.
 */
export const overlapsProtectedSpan = (
  start: number,
  end: number,
  spans: readonly ProtectedSpan[],
): boolean => anySpanOverlapping(start, end, spans, () => true);

/** Whether a span that touches `[start, end)` holds one of `kinds`. */
export const overlapsProtectedSpanOfKind = (
  start: number,
  end: number,
  kinds: ReadonlySet<ProtectedSpanKind>,
  spans: readonly ProtectedSpan[],
): boolean =>
  anySpanOverlapping(start, end, spans, (span) =>
    span.kinds.some((kind) => kinds.has(kind)),
  );
