/**
 * Post-hoc scrubber that removes residual AI‑slop markers from LLM output.
 *
 * This is a **conservative safety net** — it mechanically fixes a small set
 * of well‑known markers without changing meaning or butchering legitimate text.
 * The primary de‑slopping should happen via the humanize prompt artifact
 * (`HUMANIZE_SKILL_TEXT` below, mirrored by `scripts/prompts/humanize.txt`)
 * loaded into the agent/post‑processing pipeline; this scrubber catches what
 * leaks through.
 */

// ── Humanize skill (prompt artifact) ─────────────────────────────────────

/**
 * The single shared source of truth for the "humanize" skill loaded into every
 * LLM text-producing pipeline (agent system prompt + AI post-processing).
 *
 * Kept in code (rather than read from `scripts/prompts/humanize.txt`) because
 * the desktop app cannot read the repo's `scripts/` directory at runtime, and
 * the skill must be a first-class component of prompt assembly that tests can
 * assert on. `scripts/prompts/humanize.txt` is the human-readable mirror for
 * the standalone Python prompt harness — the two MUST stay in sync.
 */
export const HUMANIZE_SKILL_TEXT = [
  "Humanize the text: remove AI-slop markers while preserving meaning, structure, and facts.",
  "Replace em-dashes (—) with commas, periods, or colons, or restructure the sentence.",
  'Replace "delve" with "explore"; "seamless" with "smooth"; "unlock" with "enable"; "game-changer"/"transformative" with the actual benefit; "leveraging" with "using"; "utilize" with "use"; "in order to" with "to"; "a wide range of" with "many"; "cutting-edge"/"state-of-the-art" with "modern"; "robust" with "reliable"; "realm" with "area"; "in terms of" remove or rephrase; "it is important to note that"/"it is worth mentioning that" remove or condense.',
  "Write in plain, direct, active-voice language. One idea per sentence. Avoid hedging (may/might/could) unless the uncertainty is real. Avoid clichés, buzzwords, and corporate jargon. Prefer concrete examples over abstract claims.",
  "Do NOT alter code, data, or structured output (JSON, markdown tables, etc.) except the banned markers embedded in their text. Do NOT change meaning, factual accuracy, or technical specificity.",
].join("\n");

// ── Banned markers with replacements ────────────────────────────────────

interface Replacement {
  pattern: RegExp;
  replace: string;
}

// En‑dashes (U+2013) are deliberately NOT scrubbed anywhere: they are a
// legitimate range/compound separator (e.g. "1–3 sentences"), not an AI slop
// marker.
const replacements: Replacement[] = [
  // Common slop phrases (whole‑word, case‑insensitive)
  { pattern: /\bdelve\b/gi, replace: "explore" },
  { pattern: /\bseamless\b/gi, replace: "smooth" },
  { pattern: /\bunlock\b/gi, replace: "enable" },
  { pattern: /\bleveraging\b/gi, replace: "using" },
  { pattern: /\butilize\b/gi, replace: "use" },
  { pattern: /\butilizes\b/gi, replace: "uses" },
  { pattern: /\butilized\b/gi, replace: "used" },
  { pattern: /\butilizing\b/gi, replace: "using" },
  { pattern: /\bin order to\b/gi, replace: "to" },
  { pattern: /\ba wide range of\b/gi, replace: "many" },
  { pattern: /\bcutting-edge\b/gi, replace: "modern" },
  { pattern: /\blet's dive\b/gi, replace: "let's look" },

  // Remove common verbose hedges
  {
    pattern: /\bit is important to note that\b/gi,
    replace: "",
  },
  {
    pattern: /\bit is worth mentioning that\b/gi,
    replace: "",
  },
  {
    pattern: /\bit should be noted that\b/gi,
    replace: "",
  },
];

// ── Scrubber ─────────────────────────────────────────────────────────────

export interface HumanizeOptions {
  /** If true (default), trim leading/trailing whitespace from the result. */
  normalizeWhitespace?: boolean;
}

// ── Structure protection ─────────────────────────────────────────────────
//
// The scrubber runs on arbitrary Markdown assistant output. Replacing words
// or collapsing whitespace *inside* code or data corrupts it (renaming
// `lock.unlock()` to `lock.enable()`, flattening pretty-printed JSON), which
// would break the shared contract above ("Do NOT alter code, data, or
// structured output"). Text is therefore split into protected segments
// (fenced code blocks, inline code spans) and plain prose, and every
// transformation applies to prose only.

/**
 * Split text into alternating `{ protected, text }` segments at line
 * granularity. Every input line lands in exactly one block, so callers can
 * re-join the block texts with "\n" and get byte-identical structure.
 *
 * Implemented as a line scanner instead of one big regular expression: the
 * scanner is linear and auditably simple, where a regex over arbitrary LLM
 * text invites backtracking blowups.
 */
const splitProtectedSegments = (
  text: string,
): { protected: boolean; text: string }[] => {
  type Segment = { protected: boolean; text: string };
  const lineBlocks: Segment[] = [];
  let proseLines: string[] = [];
  let openFence: { lines: string[]; marker: string } | null = null;

  const flushProse = () => {
    if (proseLines.length > 0) {
      lineBlocks.push({ protected: false, text: proseLines.join("\n") });
      proseLines = [];
    }
  };

  const lines = text.split("\n");
  let lineIndex = 0;
  while (lineIndex < lines.length) {
    const line = lines[lineIndex];
    const marker = fenceMarker(line);
    if (openFence === null && marker) {
      flushProse();
      openFence = { lines: [line], marker };
      lineIndex++;
      continue;
    }
    if (openFence !== null) {
      openFence.lines.push(line);
      if (tryCloseFence(openFence, line, marker)) {
        lineBlocks.push({ protected: true, text: openFence.lines.join("\n") });
        openFence = null;
      }
      lineIndex++;
      continue;
    }

    // Indented code is read first because a four-space indent is code before it is
    // anything else. A quoted table sitting inside a code block passed the table
    // test on its own markers, split the block, and exposed the line below it.
    const indented = readIndentedCodeBlock(lines, lineIndex, proseLines);
    if (indented) {
      flushProse();
      lineBlocks.push({ protected: true, text: indented.text });
      lineIndex = indented.nextIndex;
      continue;
    }

    const table = readTableBlock(lines, lineIndex);
    if (table) {
      flushProse();
      lineBlocks.push({ protected: true, text: table.text });
      lineIndex = table.nextIndex;
      continue;
    }

    proseLines.push(line);
    lineIndex++;
  }
  flushProse();
  // Fail closed: an unterminated fence protects the rest of the text.
  if (openFence !== null) {
    lineBlocks.push({ protected: true, text: openFence.lines.join("\n") });
  }
  return lineBlocks;
};

const tryCloseFence = (
  openFence: { lines: string[]; marker: string },
  line: string,
  marker: string | null,
): boolean => {
  // A closing fence is marker-only (plus blanks). Lines with an info
  // string (e.g. ```python) inside an open fence are content; treating
  // them as closers would split the block and scrub its interior.
  if (!marker) return false;
  return FENCE_CLOSE_LINE.test(line) && closesFence(marker, openFence.marker);
};

const isIndentedLine = (line: string): boolean =>
  line.startsWith("    ") || line.startsWith("\t");

const readIndentedCodeBlock = (
  lines: string[],
  startIndex: number,
  proseLines: string[],
): { text: string; nextIndex: number } | null => {
  const line = lines[startIndex];
  if (!isIndentedLine(line)) return null;
  const prevLine =
    proseLines.length > 0
      ? (proseLines.at(-1) ?? "")
      : (lines[startIndex - 1] ?? "");
  if (startIndex > 0 && prevLine.trim() !== "") {
    return null;
  }
  const codeLines = [line];
  let nextIndex = startIndex + 1;
  while (nextIndex < lines.length) {
    const cur = lines[nextIndex];
    if (
      isIndentedLine(cur) ||
      (cur.trim() === "" &&
        nextIndex + 1 < lines.length &&
        isIndentedLine(lines[nextIndex + 1]))
    ) {
      codeLines.push(cur);
      nextIndex++;
    } else {
      break;
    }
  }
  return { text: codeLines.join("\n"), nextIndex };
};

// A block marker in front of a row is not a cell. GFM allows a table inside a
// list item or a blockquote, and the marker would otherwise count as a cell on
// every row it prefixes. Two simple patterns rather than one alternation that
// repeats: a group of quantifiers inside a repeated group is the shape static
// analysis reports as super-linear.
const QUOTE_MARKER = /^[ \t]*>[ \t]*/;
const LIST_MARKER = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;

const stripOneBlockMarker = (line: string): string =>
  line.replace(QUOTE_MARKER, "").replace(LIST_MARKER, "");

// A table's container is the quote prefix its rows share. A row that drops the
// `>` has left the blockquote, and GFM ends the table there, so reading that row
// as table text shielded prose from scrubbing.
const quoteDepth = (line: string): number => {
  let depth = 0;
  let current = line;
  let next = current.replace(QUOTE_MARKER, "");
  while (next !== current) {
    depth += 1;
    current = next;
    next = current.replace(QUOTE_MARKER, "");
  }
  return depth;
};

const stripQuoteMarkers = (line: string): string => {
  let current = line;
  for (let depth = quoteDepth(line); depth > 0; depth -= 1) {
    current = current.replace(QUOTE_MARKER, "");
  }
  return current;
};

// A delimiter row that carries a list marker opens the next list item, so it cannot
// continue the table above it: `- utilize | Detail` and `- --- | ---` are two items, and
// reading them as a table left `utilize` unscrubbed. A real delimiter inside a list item
// is an indented continuation line, which carries no marker of its own.
const carriesListMarker = (line: string): boolean =>
  LIST_MARKER.test(stripQuoteMarkers(line));

const withoutBlockMarkers = (line: string): string => {
  let current = line;
  let next = stripOneBlockMarker(current);
  // Nesting is bounded by the document rather than by a fixed depth, so repeat
  // until a pass removes nothing. Each pass shortens the line, so it terminates.
  while (next !== current) {
    current = next;
    next = stripOneBlockMarker(current);
  }
  return current;
};

// An ATX heading is a leaf block, so it cannot open a table. A heading that holds a pipe
// paired with a delimiter-shaped line and shielded its words from scrubbing.
const isAtxHeading = (line: string): boolean =>
  /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line);

// Widths are measured the way GFM counts them, a tab advancing to the next tab stop, so
// an indented delimiter is compared in columns rather than characters.
const columnWidth = (text: string): number =>
  [...text].reduce(
    (width, char) => (char === "\t" ? width + 4 - (width % 4) : width + 1),
    0,
  );

// The column where a line's own text starts. Container markers come off first: `> | a |`
// and `>     | --- |` differ by the delimiter's indent inside the quote, while `- | a |`
// and a four-space continuation differ by nothing once the marker is counted.
const textColumn = (line: string): number => {
  const text = withoutBlockMarkers(line);
  const markers = line.slice(0, line.length - text.length);
  return columnWidth(markers) + columnWidth(/^[ \t]*/.exec(text)?.[0] ?? "");
};

// GFM recognises a table only when the header and delimiter hold the same number
// of cells. Preserving a mismatched pair would shield prose from scrubbing for
// something no renderer draws as a table.
const pairsAsTable = (header: string, delimiter: string): boolean =>
  isMarkdownTableRow(header) &&
  isMarkdownTableDelimiter(delimiter) &&
  tableCells(header).length === tableCells(delimiter).length;

// A row that opens a list is a block of its own. GFM ends the table there,
// because a cell cannot hold a block-level structure.
const continuesTable = (line: string, containerDepth: number): boolean =>
  quoteDepth(line) === containerDepth &&
  !carriesListMarker(line) &&
  isMarkdownTableRow(line);

const readTableBlock = (
  lines: string[],
  startIndex: number,
): { text: string; nextIndex: number } | null => {
  const line = lines[startIndex];
  const delimiter = lines[startIndex + 1] ?? "";
  if (carriesListMarker(delimiter)) return null;
  // GFM builds a table inside one container. A delimiter that opens a blockquote
  // the header does not belong to starts a new block, and stripping its marker
  // would pair two rows no renderer draws as a table.
  if (quoteDepth(delimiter) !== quoteDepth(line)) return null;
  // A block allows three columns of indentation, and four opens an indented code block, so
  // a delimiter deeper than that cannot continue the header. Trimming hid the difference:
  // `| utilize |` followed by four spaces and `| --- |` paired as a one-column table.
  if (textColumn(delimiter) > textColumn(line) + 3) return null;
  const header = withoutBlockMarkers(line);
  // Checked after the markers come off, so `> # utilize | Detail` is a heading too.
  if (isAtxHeading(header)) return null;
  const delimiterCells = withoutBlockMarkers(delimiter);
  if (!pairsAsTable(header, delimiterCells)) return null;
  const tableLines = [line, delimiter];
  const containerDepth = quoteDepth(line);
  let nextIndex = startIndex + 2;
  while (
    nextIndex < lines.length &&
    continuesTable(lines[nextIndex], containerDepth)
  ) {
    tableLines.push(lines[nextIndex]);
    nextIndex++;
  }
  return { text: tableLines.join("\n"), nextIndex };
};

// An opening fence is a line whose first non-blank characters are a backtick
// or tilde run of 3+; it carries an optional info string after the marker.
const fenceMarker = (line: string): string | null => {
  const match = /^[ \t]*(`{3,}|~{3,})/.exec(line);
  return match?.[1] ?? null;
};

// Closing fences are marker-only lines (CommonMark: no info string allowed).
// CRLF input keeps a trailing \r on every line after the "\n" split.
const FENCE_CLOSE_LINE = /^[ \t]*(`{3,}|~{3,})[ \t]*\r?$/;

const closesFence = (marker: string, opener: string): boolean =>
  marker.startsWith(opener.charAt(0)) && marker.length >= opener.length;

// GitHub Flavored Markdown tables have a header row followed by a delimiter
// row. The delimiter contains only optional alignment colons and hyphens.
// Recognizing that pair lets the scrubber preserve every table cell verbatim.
const isEscapedAt = (text: string, index: number): boolean => {
  let backslashes = 0;
  for (
    let cursor = index - 1;
    cursor >= 0 && text[cursor] === "\\";
    cursor -= 1
  ) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
};

// A cell may hold an escaped pipe, so `| a \| b | c |` is a two-cell row. A
// plain split counts three and then rejects a table GFM does render.
// Markdown's own boundary spacing is a space, a tab, and the CR a CRLF split
// leaves behind. `String.trim` also strips a non-breaking space, which is cell
// content: a header opening on one then loses a cell and no longer matches its
// delimiter.
const isMarkdownSpacing = (char: string): boolean =>
  char === " " || char === "\t" || char === "\r";

// Both ends are walked by index rather than matched with an anchored run. A
// trailing `[ \t\r]+$` backtracks from every offset in a long internal run of
// spaces, so a single wide table row cost the renderer milliseconds.
const trimMarkdownSpacing = (line: string): string => {
  let end = line.length;
  while (end > 0 && isMarkdownSpacing(line[end - 1])) end -= 1;
  let start = 0;
  while (start < end && (line[start] === " " || line[start] === "\t"))
    start += 1;
  return line.slice(start, end);
};

const stripOuterPipes = (
  line: string,
): { body: string; opened: boolean; closed: boolean } => {
  let body = trimMarkdownSpacing(line);
  const opened = body.startsWith("|");
  if (opened) body = body.slice(1);
  const last = body.length - 1;
  const closed = last >= 0 && body[last] === "|" && !isEscapedAt(body, last);
  return { body: closed ? body.slice(0, last) : body, opened, closed };
};

const splitOnPipes = (body: string): string[] => {
  const cells: string[] = [];
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] !== "|" || isEscapedAt(body, index)) continue;
    cells.push(body.slice(start, index));
    start = index + 1;
  }
  cells.push(body.slice(start));
  return cells;
};

const tableCells = (line: string): string[] => {
  const { body, opened, closed } = stripOuterPipes(line);
  // A lone pipe is not a cell: GFM needs a separator with content either side of
  // it, so `|` alone carries nothing and must not count as a one-cell header that
  // shields the block below it. `||` is one explicitly empty cell and stays valid.
  if (opened && !closed && body === "") return [];
  return splitOnPipes(body);
};

const isMarkdownTableDelimiter = (line: string): boolean => {
  const cells = tableCells(line);
  // A single-column table is valid GFM, and its delimiter row still needs a
  // pipe. Without that test a bare `---` would read as a table and shield the
  // prose after it.
  return (
    line.includes("|") &&
    cells.length > 0 &&
    cells.every((cell) => /^:?-+:?$/.test(trimMarkdownSpacing(cell)))
  );
};

const isMarkdownTableRow = (line: string): boolean => line.includes("|");

/** End index of the inline code span starting at `from`, or -1. */
const findInlineCodeEnd = (text: string, from: number): number => {
  if (text[from] !== "`") return -1;
  let end = from;
  while (end < text.length && text[end] === "`") end++;
  const run = text.slice(from, end);
  const close = text.indexOf(run, end);
  // Inline code spans do not cross line breaks.
  if (close === -1 || text.slice(end, close).includes("\n")) return -1;
  return close + run.length;
};

/** Split a prose block on single-line inline code spans (no regex). */
const splitInlineCode = (
  text: string,
): { protected: boolean; text: string }[] => {
  const segments: { protected: boolean; text: string }[] = [];
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const protectedEnd = findInlineCodeEnd(text, i);
    if (protectedEnd === -1) {
      i++;
      continue;
    }
    if (i > start) {
      segments.push({ protected: false, text: text.slice(start, i) });
    }
    segments.push({ protected: true, text: text.slice(i, protectedEnd) });
    i = protectedEnd;
    start = protectedEnd;
  }
  if (start < text.length) {
    segments.push({ protected: false, text: text.slice(start) });
  }
  return segments;
};

/**
 * Apply the post‑hoc scrubber to a string of LLM‑generated text.
 *
 * Returns the cleaned text. Code and structured content (fenced blocks,
 * inline code, tables, and standalone JSON) pass through untouched.
 * Whitespace normalization collapses horizontal runs only — paragraph breaks
 * and line structure are preserved.
 * If `normalizeWhitespace` is true (default), leading/trailing whitespace is
 * trimmed.
 */
const isStandaloneJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

export const humanizeScrub = (
  text: string | null | undefined,
  options: HumanizeOptions = {},
): string => {
  if (!text) return "";
  // JSON is structured output even when a model did not put it in a fenced
  // block. Leave it byte-for-byte intact rather than rewriting a value or
  // normalizing its whitespace.
  if (isStandaloneJson(text)) return text;

  const { normalizeWhitespace = true } = options;

  const scrubProse = (prose: string): string => {
    // Em‑dashes → comma first (was first in the old ordered list). Horizontal
    // whitespace folds into the comma; a newline that followed the dash is
    // eaten and re-emitted unchanged so lists/paragraphs never merge.
    let out = prose.replace(
      /[ \t]*—[ \t]*(\r?\n)?/gu, // NOSONAR: linear whitespace scan
      (_match, newline: string | undefined) => (newline ? `,${newline}` : ", "),
    );
    for (const { pattern, replace } of replacements) {
      out = out.replace(pattern, replace);
    }
    // Clean up double spaces left by removed phrases. Horizontal runs only:
    // newlines carry paragraph/list structure, and a line's leading indent
    // (indented code blocks, nested lists) is preserved verbatim. The
    // alternation tries the line-start run first, so indentation wins.
    return out.replace(
      /(^[ \t]+)|[ \t]{2,}/gm,
      (_run, indent: string | undefined) => indent ?? " ",
    );
  };

  let result = splitProtectedSegments(text)
    .map((block) => {
      if (block.protected) {
        return block.text;
      }
      // Inline-code spans inside a prose block concatenate without the
      // line-level "\n" (they never crossed a line boundary).
      return splitInlineCode(block.text)
        .map((segment) =>
          segment.protected ? segment.text : scrubProse(segment.text),
        )
        .join("");
    })
    .join("\n");

  if (normalizeWhitespace) {
    result = result.trim();
  }

  return result;
};
