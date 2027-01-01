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
// unless it is the value of a `zIndex` property, where the string reaches the
// DOM as the layer itself. CSS has no `//` form, so only its block comments are
// masked, and a quote inside one of those is skipped so a value such as
// `content: "/*"` cannot blank the rest of the file.
function maskComments(rel, text) {
  const masked = text.split("");
  const mask = (ranges) => {
    for (const range of ranges ?? []) {
      for (let i = range.pos; i < range.end; i += 1) masked[i] = " ";
    }
  };
  if (extname(rel) === ".css") {
    let i = 0;
    while (i < text.length) {
      const char = text[i];
      if (char === '"' || char === "'") {
        i += 1;
        while (i < text.length && text[i] !== char) {
          i += text[i] === "\\" ? 2 : 1;
        }
        i += 1;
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
    return masked.join("");
  }
  const scriptKind =
    extname(rel) === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  // Comments sit between tokens, so the walk has to reach tokens too. A node
  // walk alone misses a comment with no node after it, such as the only
  // argument of a call.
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

  // A string handed to `cssText` or to `setAttribute("style", ...)` lands in the
  // DOM as the style itself, so the scan reads it like a style block.
  const reachesDomAsStyle = (node, parent) => {
    if (parent?.kind === ts.SyntaxKind.PropertyAssignment) {
      return /^["']?css-?text["']?$/i.test(parent.name.getText(sourceFile));
    }
    if (parent?.kind === ts.SyntaxKind.BinaryExpression) {
      const left = parent.left;
      if (left?.kind === ts.SyntaxKind.PropertyAccessExpression) {
        return /^css-?text$/i.test(left.name.getText(sourceFile));
      }
      if (left?.kind === ts.SyntaxKind.ElementAccessExpression) {
        return /^["']css-?text["']$/i.test(
          left.argumentExpression?.getText(sourceFile) ?? "",
        );
      }
      return false;
    }
    if (parent?.kind === ts.SyntaxKind.CallExpression) {
      const first = parent.arguments[0];
      return (
        parent.arguments[1] === node &&
        parent.expression.getText(sourceFile).endsWith("setAttribute") &&
        first?.kind === ts.SyntaxKind.StringLiteral &&
        first.text === "style"
      );
    }
    return false;
  };

  const maskInertLayerExample = (node) => {
    const kind = node.kind;
    const isStringLike =
      kind === ts.SyntaxKind.StringLiteral ||
      kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral ||
      kind === ts.SyntaxKind.TemplateExpression;
    if (isStringLike && /\bz-?index\s*[:=]/i.test(node.getText(sourceFile))) {
      const parent = node.parent;
      const isLayerValue =
        parent?.kind === ts.SyntaxKind.PropertyAssignment &&
        /^["']?z-?index["']?$/i.test(parent.name.getText(sourceFile));
      if (!isLayerValue && !reachesDomAsStyle(node, parent)) {
        if (kind !== ts.SyntaxKind.TemplateExpression) {
          mask([{ pos: node.getStart(sourceFile), end: node.getEnd() }]);
          ts.forEachChild(node, maskInertLayerExample);
          return;
        }
        // Only the literal chunks are inert. A substitution is code, so a layer
        // written inside `${...}` stays visible to the scan.
        mask([
          { pos: node.head.getStart(sourceFile), end: node.head.getEnd() },
        ]);
        for (const span of node.templateSpans) {
          mask([
            {
              pos: span.literal.getStart(sourceFile),
              end: span.literal.getEnd(),
            },
          ]);
        }
      }
    }
    ts.forEachChild(node, maskInertLayerExample);
  };
  maskInertLayerExample(sourceFile);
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
