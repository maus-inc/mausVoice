import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Every dialog must have an accessible-name route in its JSX structure.
 *
 * MUI's Dialog provides a generated title id to DialogTitle, so a bare
 * `<Dialog><DialogTitle>` is named even without an explicit
 * `aria-labelledby`. This audit checks the structure per Dialog: a title or
 * label on one dialog cannot exempt a sibling or a nested dialog. The source is
 * parsed as TSX rather than scanned with a tag regex, so comments, string
 * literals and `>` characters inside JSX expressions are not mistaken for
 * dialog boundaries. It does not evaluate conditional rendering or dynamic
 * values, nor does it inspect the rendered accessibility tree; runtime tests
 * and the per-instance UI audit must establish those cases.
 */

const REPO_ROOT = new URL("../../../../../", import.meta.url);
const COMPONENTS_DIR = "apps/desktop/src/components";
type JsxOpening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
type DialogSite = { opening: JsxOpening; children: readonly ts.Node[] };

/** Every component source under `components/`, found rather than listed. */
const overlaySources = (): string[] => {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith(".tsx")) continue;
      if (/\.(test|spec|stories)\.tsx$/.test(entry.name)) continue;
      const source = readFileSync(full, "utf8");
      if (!/<Dialog\b/.test(source)) continue;
      found.push(full);
    }
  };
  walk(fileURLToPath(new URL(COMPONENTS_DIR, REPO_ROOT)));
  return found;
};

const propertyName = (name: ts.PropertyName | ts.MemberName): string | null => {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
};

const jsxTagName = (opening: JsxOpening): string | null =>
  ts.isIdentifier(opening.tagName) ? opening.tagName.text : null;

const jsxAttribute = (
  opening: JsxOpening,
  name: string,
): ts.JsxAttribute | undefined =>
  opening.attributes.properties.find(
    (property): property is ts.JsxAttribute =>
      ts.isJsxAttribute(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === name,
  );

const dialogSites = (source: string): DialogSite[] => {
  const sourceFile = ts.createSourceFile(
    "overlay-audit.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const sites: DialogSite[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && jsxTagName(node.openingElement) === "Dialog") {
      sites.push({
        opening: node.openingElement,
        children: [...node.children],
      });
    } else if (
      ts.isJsxSelfClosingElement(node) &&
      jsxTagName(node) === "Dialog"
    ) {
      sites.push({ opening: node, children: [] });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sites;
};

/** Visit one dialog's content but do not attribute nested-dialog content to it. */
const visitDialogContent = (
  children: readonly ts.Node[],
  visit: (node: ts.Node) => void,
): void => {
  const walk = (node: ts.Node): void => {
    if (
      (ts.isJsxElement(node) && jsxTagName(node.openingElement) === "Dialog") ||
      (ts.isJsxSelfClosingElement(node) && jsxTagName(node) === "Dialog")
    ) {
      return;
    }
    visit(node);
    ts.forEachChild(node, walk);
  };
  children.forEach(walk);
};

const hasRenderedReference = (
  children: readonly ts.Node[],
  reference: string,
): boolean => {
  let found = false;
  visitDialogContent(children, (node) => {
    const opening = ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : null;
    if (!opening) return;
    for (const attributeName of ["id", "titleId"]) {
      const attribute = jsxAttribute(opening, attributeName);
      const initializer = attribute?.initializer;
      if (
        initializer &&
        ts.isJsxExpression(initializer) &&
        initializer.expression &&
        ts.isIdentifier(initializer.expression) &&
        initializer.expression.text === reference
      ) {
        found = true;
      } else if (
        initializer &&
        ts.isStringLiteral(initializer) &&
        initializer.text.split(/\s+/).includes(reference)
      ) {
        found = true;
      }
    }
  });
  return found;
};

const hasNonEmptyText = (expression: ts.Expression | undefined): boolean => {
  if (!expression) return false;
  if (
    ts.isStringLiteral(expression) ||
    ts.isNoSubstitutionTemplateLiteral(expression)
  ) {
    return expression.text.trim().length > 0;
  }
  if (
    expression.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(expression) && expression.text === "undefined")
  ) {
    return false;
  }
  return true;
};

const hasAriaLabel = (opening: JsxOpening): boolean => {
  const initializer = jsxAttribute(opening, "aria-label")?.initializer;
  if (!initializer) return false;
  if (ts.isStringLiteral(initializer))
    return initializer.text.trim().length > 0;
  if (ts.isJsxExpression(initializer)) {
    return hasNonEmptyText(initializer.expression);
  }
  return false;
};

const hasPaperSlotLabel = (opening: JsxOpening): boolean => {
  const slotProps = jsxAttribute(opening, "slotProps")?.initializer;
  if (!slotProps || !ts.isJsxExpression(slotProps) || !slotProps.expression) {
    return false;
  }
  const slots = slotProps.expression;
  if (!ts.isObjectLiteralExpression(slots)) return false;
  const paper = slots.properties.find(
    (property) =>
      ts.isPropertyAssignment(property) &&
      propertyName(property.name) === "paper",
  );
  if (!paper || !ts.isPropertyAssignment(paper)) return false;
  const paperValue = paper.initializer;
  if (!ts.isObjectLiteralExpression(paperValue)) return false;
  return paperValue.properties.some(
    (property) =>
      ts.isPropertyAssignment(property) &&
      propertyName(property.name) === "aria-label" &&
      hasNonEmptyText(property.initializer),
  );
};

const rendersTitle = (children: readonly ts.Node[]): boolean => {
  let found = false;
  visitDialogContent(children, (node) => {
    if (
      (ts.isJsxElement(node) &&
        ["DialogTitle", "DialogTitleWithClose"].includes(
          jsxTagName(node.openingElement) ?? "",
        )) ||
      (ts.isJsxSelfClosingElement(node) &&
        ["DialogTitle", "DialogTitleWithClose"].includes(
          jsxTagName(node) ?? "",
        ))
    ) {
      found = true;
    }
  });
  return found;
};

const labelReferences = (opening: JsxOpening): string[] => {
  const initializer = jsxAttribute(opening, "aria-labelledby")?.initializer;
  if (!initializer) return [];
  if (ts.isStringLiteral(initializer)) {
    const references = initializer.text.trim();
    return references ? references.split(/\s+/) : [];
  }
  if (
    ts.isJsxExpression(initializer) &&
    initializer.expression &&
    ts.isIdentifier(initializer.expression) &&
    initializer.expression.text !== "undefined"
  ) {
    return [initializer.expression.text];
  }
  return [];
};

const findUnnamedDialogs = (
  source: string,
  sourceLabel = "fixture.tsx",
): string[] =>
  dialogSites(source).flatMap((site, index) => {
    const opening = site.opening;
    const hasExplicitLabel =
      labelReferences(opening).length > 0 ||
      hasAriaLabel(opening) ||
      hasPaperSlotLabel(opening);
    if (hasExplicitLabel || rendersTitle(site.children)) return [];
    return [`${sourceLabel} #${index + 1}`];
  });

const findDanglingDialogLabels = (
  source: string,
  sourceLabel = "fixture.tsx",
): string[] =>
  dialogSites(source).flatMap((site, index) =>
    labelReferences(site.opening)
      .filter((reference) => !hasRenderedReference(site.children, reference))
      .map((reference) => `${sourceLabel} #${index + 1} → ${reference}`),
  );

describe("dialog accessible names", () => {
  it("gives every Dialog a name by one of the three routes", () => {
    const unnamed = overlaySources().flatMap((file) =>
      findUnnamedDialogs(
        readFileSync(file, "utf8"),
        relative(fileURLToPath(REPO_ROOT), file),
      ),
    );
    expect(unnamed).toEqual([]);
  });

  it("does not treat empty or valueless label attributes as accessible names", () => {
    const source = `
      <Dialog aria-label />
      <Dialog aria-label="" />
      <Dialog aria-label={undefined} />
      <Dialog aria-label={null} />
      <Dialog aria-labelledby="  " />
      <Dialog aria-labelledby={undefined} />
      <Dialog slotProps={{ paper: { "aria-label": "" } }} />
    `;
    expect(findUnnamedDialogs(source)).toEqual([
      "fixture.tsx #1",
      "fixture.tsx #2",
      "fixture.tsx #3",
      "fixture.tsx #4",
      "fixture.tsx #5",
      "fixture.tsx #6",
      "fixture.tsx #7",
    ]);
  });

  it("does not let one dialog's title exempt an unnamed sibling", () => {
    const source = `
      <Dialog><DialogTitle>Named first</DialogTitle></Dialog>
      <Dialog><TextField label="No dialog title" /></Dialog>
    `;
    expect(findUnnamedDialogs(source)).toEqual(["fixture.tsx #2"]);
  });

  it("does not count a nested dialog title as its parent title", () => {
    const source = `
      <Dialog>
        <Dialog><DialogTitle>Inner title</DialogTitle></Dialog>
      </Dialog>
    `;
    expect(findUnnamedDialogs(source)).toEqual(["fixture.tsx #1"]);
  });

  it("does not let a sibling id satisfy a dangling dialog label", () => {
    const source = `
      <Dialog aria-labelledby={sharedTitleId}>
        <DialogTitle id={sharedTitleId}>First title</DialogTitle>
      </Dialog>
      <Dialog aria-labelledby={sharedTitleId}><TextField /></Dialog>
    `;
    expect(findDanglingDialogLabels(source)).toEqual([
      "fixture.tsx #2 → sharedTitleId",
    ]);
  });

  it("points every aria-labelledby at an id rendered inside its dialog", () => {
    const dangling = overlaySources().flatMap((file) =>
      findDanglingDialogLabels(
        readFileSync(file, "utf8"),
        relative(fileURLToPath(REPO_ROOT), file),
      ),
    );
    expect(dangling).toEqual([]);
  });

  it("accepts a title reference rendered inside its own dialog", () => {
    const source = `
      <Dialog aria-labelledby={dialogTitleId} sx={(theme) => ({ width: theme.spacing(40) })}>
        <DialogTitle id={dialogTitleId}>Dialog title</DialogTitle>
      </Dialog>
    `;
    expect(findUnnamedDialogs(source)).toEqual([]);
    expect(findDanglingDialogLabels(source)).toEqual([]);
  });

  it("finds the dialogs it is meant to police", () => {
    // Guards against the walk silently matching nothing, which would make both
    // assertions above vacuously true.
    expect(overlaySources().length).toBeGreaterThan(25);
  });
});
