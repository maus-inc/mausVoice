#!/usr/bin/env node
/**
 * Guardrails so the UI language and production copy stay unified.
 * Run from lint-desktop / `pnpm --filter desktop lint`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const root = join(import.meta.dirname, "..", "src");
const localesRoot = join(root, "i18n", "locales");

const allowHex = new Set([
  "styles/palette.ts",
  "styles/tokens.css",
  "styles/shadows.ts",
  "components/onboarding/TutorialForm.tsx",
  "components/welcome/VectorField.tsx",
]);

/**
 * Files that must paint above every layer the ladder can ever hold, so they
 * cannot name a rung. The global error overlay renders before React and has to
 * survive a broken stylesheet, so it takes the largest z-index there is.
 */
const allowRawOverlayLayer = new Set(["utils/global-error-overlay.utils.ts"]);

/**
 * Non-UI files that legitimately mention em dashes in dash-scrubbing logic,
 * LLM anti-em-dash prompt instructions, or dev-only preview fixtures.
 * No UI component or locale catalog may be added here.
 */
const allowDashInStrings = new Set([
  "agents/agent-configs.ts",
  "preview/scenarios.ts",
  "utils/fast-style.utils.ts",
  "utils/humanize.utils.ts",
  "utils/tone.utils.ts",
]);

/**
 * Rejects any em dash (U+2014), horizontal bar (U+2015), HTML dash entity,
 * or non-range en dash (U+2013 not flanked by digits like "1-3" / "1–3").
 */
const PROHIBITED_DASH_RE =
  /\u2014|\u2015|(?<!\d)\u2013|\u2013(?!\d)|&[mn]dash;|&#(?:8211|8212|x2013|x2014);/i;

export function findProhibitedProductionDash(value) {
  if (typeof value !== "string" || value.length === 0) {
    return null;
  }
  const match = PROHIBITED_DASH_RE.exec(value);
  return match ? match[0] : null;
}

function isTestFile(rel) {
  return (
    rel.includes("__tests__/") ||
    rel.endsWith(".test.ts") ||
    rel.endsWith(".test.tsx") ||
    rel.endsWith(".spec.ts") ||
    rel.endsWith(".spec.tsx")
  );
}

function isFormattedMessageTag(tag) {
  if (!tag) return false;
  const isJsxTag =
    ts.isJsxSelfClosingElement(tag) || ts.isJsxOpeningElement(tag);
  return (
    isJsxTag &&
    ts.isIdentifier(tag.tagName) &&
    tag.tagName.text === "FormattedMessage"
  );
}

function enclosingJsxAttribute(node) {
  let parent = node.parent;
  if (parent && ts.isJsxExpression(parent)) {
    parent = parent.parent;
  }
  return parent && ts.isJsxAttribute(parent) ? parent : null;
}

function isFormattedMessageDescription(node) {
  const attr = enclosingJsxAttribute(node);
  if (
    !attr ||
    !ts.isIdentifier(attr.name) ||
    attr.name.text !== "description"
  ) {
    return false;
  }
  return isFormattedMessageTag(attr.parent?.parent);
}

const STRING_LIKE_KINDS = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
]);

function checkDashNode(node, sourceFile, rel, issues) {
  if (STRING_LIKE_KINDS.has(node.kind)) {
    if (isFormattedMessageDescription(node)) return;
    const hit = findProhibitedProductionDash(node.text);
    if (!hit) return;
    const { line } = sourceFile.getLineAndCharacterOfPosition(
      node.getStart(sourceFile),
    );
    issues.push(
      `${rel}:${line + 1}: prohibited dash ${JSON.stringify(hit)} in string literal`,
    );
    return;
  }
  if (!ts.isJsxText(node)) return;
  const hit =
    findProhibitedProductionDash(node.text) ??
    findProhibitedProductionDash(node.getText(sourceFile));
  if (!hit) return;
  const { line } = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile),
  );
  issues.push(
    `${rel}:${line + 1}: prohibited dash ${JSON.stringify(hit)} in JSX text`,
  );
}

export function scanSourceDashes(rel, text) {
  const issues = [];
  if (allowDashInStrings.has(rel) || isTestFile(rel)) {
    return issues;
  }
  const ext = extname(rel);
  if (ext !== ".ts" && ext !== ".tsx") {
    return issues;
  }
  const scriptKind = ext === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );

  const visit = (node) => {
    checkDashNode(node, sourceFile, rel, issues);
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return issues;
}

export function scanLocaleCatalog(localeLabel, messages) {
  const issues = [];
  for (const [key, value] of Object.entries(messages)) {
    const hit = findProhibitedProductionDash(value);
    if (hit) {
      issues.push(
        `${localeLabel}:${key}: prohibited dash ${JSON.stringify(hit)} in locale message`,
      );
    }
  }
  return issues;
}

// The key and the value are each optionally quoted, because `zIndex: "1400"`,
// `"zIndex": 1400` and `"z-index": "1400"` all reach the DOM as a raw layer.
// The value is a whole numeric literal, so `1_400`, `1e3`, `0x3e8` and `.5e4`
// are read at their value rather than skipped for not being a run of digits.
// `=` covers `el.style.zIndex = 1400`, which reaches the DOM the same way.
const NUMERIC_LITERAL = String.raw`(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.[\d_]+)(?:e[+-]?\d+)?)`;
const RAW_OVERLAY_LAYER = new RegExp(
  // The leading guard keeps a longer identifier such as `maxZIndex` from
  // matching, because its property name is not `zIndex`.
  String.raw`(?<![\w$])["']?z-?index["']?\s*(?::|=(?!=))\s*["']?(${NUMERIC_LITERAL})`,
  "gi",
);
const LEGACY_BLUE = /#1b8af8|#3198ff|#1a7cd4|#2787e6/i;

// 1000 is the floor of the floating-surface band, and every layer there decides
// whether a surface lands above or below the title bar. Name a rung in
// `styles/layers.ts` instead of carrying a literal that can drift.
function scanOverlayLayers(rel, text) {
  if (rel === "styles/layers.ts" || allowRawOverlayLayer.has(rel)) return [];
  const issues = [];
  for (const [, value] of text.matchAll(RAW_OVERLAY_LAYER)) {
    if (Number(value.replaceAll("_", "")) >= 1000) {
      issues.push(
        `${rel}: raw overlay layer ${value}, name a rung in styles/layers.ts`,
      );
    }
  }
  return issues;
}

function scanLegacyBlues(rel, text) {
  if (allowHex.has(rel)) return [];
  const blues = (text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).filter((h) =>
    LEGACY_BLUE.test(h),
  );
  return blues.length ? [`${rel}: leftover hue-blue ${blues.join(",")}`] : [];
}

// The text rules read raw literals, so a comment that mentions one would fail
// the file that explains the rule. Mask comment ranges before they run, using
// the ranges the parser attaches to nodes, which keeps a `/*` inside a regex
// literal or a string from being read as a comment. Offsets are preserved so a
// finding still points at the line it came from.
//
// A string that spells a layer out is inert, so its contents are masked too,
// unless it is the value of a `zIndex` property or it is handed to the DOM as
// the style itself. CSS has no `//` form, so only its block comments are
// masked, and a quote inside one of those is skipped so a value such as
// `content: "/*"` cannot blank the rest of the file.

const LAYER_TEXT = /\bz-?index\s*[:=]/i;
const CSS_TEXT_KEY = /^["']?css-?text["']?$/i;
const CSS_TEXT_IDENT = /^css-?text$/i;
const STRING_NODE_KINDS = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateExpression,
]);

const makeMask = (text) => {
  const masked = text.split("");
  const mask = (ranges) => {
    for (const range of ranges ?? []) {
      for (let i = range.pos; i < range.end; i += 1) masked[i] = " ";
    }
  };
  return { masked, mask };
};

// `//` is not a comment in CSS, and a quote can hold a `/*`, so the scan walks
// the text and skips quoted runs before it looks for a block comment.
function maskCssComments(text, mask) {
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === '"' || char === "'") {
      i = skipQuoted(text, i);
      continue;
    }
    if (char === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      const end = close === -1 ? text.length : close + 2;
      mask([{ pos: i, end }]);
      i = end;
      continue;
    }
    i += 1;
  }
}

function skipQuoted(text, start) {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length && text[i] !== quote) {
    i += text[i] === "\\" ? 2 : 1;
  }
  return i + 1;
}

// Comments sit between tokens, so the walk has to reach tokens too. A node walk
// alone misses a comment with no node after it, such as the only argument of a
// call.
function maskScriptComments(rel, text, mask) {
  const scriptKind =
    extname(rel) === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  const visit = (node) => {
    mask(ts.getLeadingCommentRanges(text, node.getFullStart()));
    mask(ts.getTrailingCommentRanges(text, node.getEnd()));
    for (const child of node.getChildren(sourceFile)) {
      if (child.kind >= ts.SyntaxKind.FirstNode) {
        visit(child);
        continue;
      }
      mask(ts.getLeadingCommentRanges(text, child.getFullStart()));
      mask(ts.getTrailingCommentRanges(text, child.getEnd()));
    }
  };
  visit(sourceFile);
  maskInertLayerExamples(sourceFile, mask);
}

// A string handed to `cssText`, or to `setAttribute` for the style attribute,
// lands in the DOM as the style itself, so the scan reads it like a style
// block. A string anywhere else is documentation and stays inert. Parentheses,
// assertions and non-null markers change nothing about where a string lands, so
// the check reads through them. The check is lexical: a literal held in a
// variable and assigned to a style later is read as prose, which
// `docs/decisions/title-bar-overlay-layering.md` records as a known limit.
const isTransparentWrapper = (node) =>
  node.kind === ts.SyntaxKind.ParenthesizedExpression ||
  node.kind === ts.SyntaxKind.AsExpression ||
  node.kind === ts.SyntaxKind.NonNullExpression ||
  node.kind === ts.SyntaxKind.SatisfiesExpression;

function effectiveParent(node) {
  let parent = node.parent;
  while (parent !== undefined && isTransparentWrapper(parent)) {
    parent = parent.parent;
  }
  return parent;
}

function stringReachesDom(node, parent) {
  if (parent?.kind === ts.SyntaxKind.PropertyAssignment) {
    return CSS_TEXT_KEY.test(parent.name.getText());
  }
  if (parent?.kind === ts.SyntaxKind.BinaryExpression) {
    return assignmentTargetReachesDom(parent.left);
  }
  return setsStyleAttribute(node, parent);
}

const isStyleName = (node) =>
  node?.kind === ts.SyntaxKind.StringLiteral && node.text === "style";

function setsStyleAttribute(node, parent) {
  if (parent?.kind !== ts.SyntaxKind.CallExpression) return false;
  if (!parent.expression.getText().endsWith("setAttribute")) return false;
  const [attribute, value] = parent.arguments;
  return value === node && isStyleName(attribute);
}

function assignmentTargetReachesDom(left) {
  if (left?.kind === ts.SyntaxKind.PropertyAccessExpression) {
    return CSS_TEXT_IDENT.test(left.name.getText());
  }
  if (left?.kind !== ts.SyntaxKind.ElementAccessExpression) return false;
  return CSS_TEXT_KEY.test(left.argumentExpression?.getText() ?? "");
}

// Only the literal chunks of a template are inert. A substitution is code, so a
// layer written inside `${...}` stays visible to the scan.
function maskString(node, mask) {
  if (node.kind !== ts.SyntaxKind.TemplateExpression) {
    mask([{ pos: node.getStart(), end: node.getEnd() }]);
    return;
  }
  mask([{ pos: node.head.getStart(), end: node.head.getEnd() }]);
  for (const span of node.templateSpans) {
    mask([{ pos: span.literal.getStart(), end: span.literal.getEnd() }]);
  }
}

const isStringLike = (node) => STRING_NODE_KINDS.has(node.kind);

const isInertLayerString = (node) =>
  isStringLike(node) && LAYER_TEXT.test(node.getText());

function maskInertLayerExamples(sourceFile, mask) {
  // Once a string lands in the DOM as the style, everything inside it is style
  // text, including a string in one of its substitutions, so the context
  // follows the walk down and nothing below it is masked.
  const visit = (node, inStyleText) => {
    const styleText =
      inStyleText ||
      (isStringLike(node) && stringReachesDom(node, effectiveParent(node)));
    if (!styleText && isInertLayerString(node)) {
      maskString(node, mask);
    }
    ts.forEachChild(node, (child) => visit(child, styleText));
  };
  visit(sourceFile, false);
}

function maskComments(rel, text) {
  const { masked, mask } = makeMask(text);
  if (extname(rel) === ".css") {
    maskCssComments(text, mask);
  } else {
    maskScriptComments(rel, text, mask);
  }
  return masked.join("");
}

export function scanSourceText(rel, text) {
  const issues = [];
  const code = maskComments(rel, text);
  if (/transition:\s*["']?all["']?/.test(code)) {
    issues.push(`${rel}: transition: all`);
  }
  if (/borderRadius:\s*["']\d+px["']/.test(code)) {
    issues.push(`${rel}: pixel borderRadius literal`);
  }
  if (/\.format\(\s*["']MMM /.test(code)) {
    issues.push(`${rel}: dayjs display format string`);
  }
  issues.push(
    ...scanOverlayLayers(rel, code),
    ...scanLegacyBlues(rel, code),
    ...scanSourceDashes(rel, text),
  );
  return issues;
}

function runCli() {
  const failures = [];

  function walk(dir) {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        if (name === "__tests__" || name === ".cache") continue;
        walk(p);
        continue;
      }
      if (![".ts", ".tsx", ".css"].includes(extname(p))) continue;
      const rel = relative(root, p).replaceAll("\\", "/");
      const text = readFileSync(p, "utf8");
      failures.push(...scanSourceText(rel, text));
    }
  }

  walk(root);

  for (const name of readdirSync(localesRoot).sort()) {
    if (!name.endsWith(".json")) continue;
    const p = join(localesRoot, name);
    const messages = JSON.parse(readFileSync(p, "utf8"));
    failures.push(...scanLocaleCatalog(`i18n/locales/${name}`, messages));
  }

  if (failures.length) {
    console.error(
      "ui-lint failed:\n" + failures.map((f) => `  - ${f}`).join("\n"),
    );
    process.exit(1);
  }
  console.log("ui-lint ok");
}

const isMain =
  typeof process.argv[1] === "string" &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  runCli();
}
