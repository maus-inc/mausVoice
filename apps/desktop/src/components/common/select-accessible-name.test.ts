import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * MUI Select exposes a button-like combobox and must have an explicit accessible
 * name. A nearby Typography label is visual context, not a programmatic name.
 * Accept MUI's labelId/aria-labelledby/aria-label routes, including the
 * documented inputProps route. This source check does not inspect rendered
 * accessible names, open-popup semantics, or the wrapper components' runtime
 * instances; those still need component/browser evidence.
 */
const REPO_ROOT = new URL("../../../../../", import.meta.url);
const COMPONENTS_DIR = "apps/desktop/src/components";
type JsxOpening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
type SelectSite = { opening: JsxOpening; file: string; source: ts.SourceFile };

const sourceFiles = (): string[] => {
  const files: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        entry.name.endsWith(".tsx") &&
        !/\.(test|spec|stories)\.tsx$/.test(entry.name)
      ) {
        files.push(full);
      }
    }
  };
  walk(fileURLToPath(new URL(COMPONENTS_DIR, REPO_ROOT)));
  return files;
};

const namedProperty = (
  name: ts.PropertyName | ts.JsxAttributeName,
): string | null => {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isJsxNamespacedName(name))
    return `${name.namespace.text}:${name.name.text}`;
  return null;
};

const importBindings = (source: ts.SourceFile) => {
  const aliases = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.importClause ||
      statement.importClause.isTypeOnly
    ) {
      continue;
    }
    const module = statement.moduleSpecifier.text;
    const bindings = statement.importClause.namedBindings;
    if (module === "@mui/material/Select" && statement.importClause.name) {
      aliases.add(statement.importClause.name.text);
    }
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      if (module === "@mui/material") namespaces.add(bindings.name.text);
      continue;
    }
    if (module !== "@mui/material" && module !== "@mui/material/Select") {
      continue;
    }
    for (const element of bindings.elements) {
      if (element.isTypeOnly) continue;
      const imported = element.propertyName?.text ?? element.name.text;
      if (imported === "Select") aliases.add(element.name.text);
    }
  }
  return { aliases, namespaces };
};

const selectSites = (file: string, text: string): SelectSite[] => {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const { aliases, namespaces } = importBindings(source);
  const sites: SelectSite[] = [];
  const isSelect = (opening: JsxOpening): boolean => {
    const tag = opening.tagName;
    if (ts.isIdentifier(tag)) return aliases.has(tag.text);
    return (
      ts.isPropertyAccessExpression(tag) &&
      ts.isIdentifier(tag.expression) &&
      namespaces.has(tag.expression.text) &&
      tag.name.text === "Select"
    );
  };
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      isSelect(node)
    ) {
      sites.push({ opening: node, file, source });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return sites;
};

const jsxAttribute = (
  opening: JsxOpening,
  name: string,
): ts.JsxAttribute | undefined =>
  opening.attributes.properties.find(
    (property): property is ts.JsxAttribute =>
      ts.isJsxAttribute(property) && namedProperty(property.name) === name,
  );

const hasExpressionValue = (expression: ts.Expression | undefined): boolean => {
  if (!expression) return false;
  if (
    expression.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(expression) && expression.text === "undefined") ||
    ((ts.isStringLiteral(expression) ||
      ts.isNoSubstitutionTemplateLiteral(expression)) &&
      expression.text.trim().length === 0)
  ) {
    return false;
  }
  return true;
};

const hasValue = (initializer: ts.JsxAttributeValue | undefined): boolean => {
  if (!initializer) return false;
  if (ts.isStringLiteral(initializer))
    return initializer.text.trim().length > 0;
  return (
    ts.isJsxExpression(initializer) &&
    hasExpressionValue(initializer.expression)
  );
};

const hasInputPropName = (opening: JsxOpening): boolean => {
  const initializer = jsxAttribute(opening, "inputProps")?.initializer;
  if (
    !initializer ||
    !ts.isJsxExpression(initializer) ||
    !initializer.expression ||
    !ts.isObjectLiteralExpression(initializer.expression)
  ) {
    return false;
  }
  const inputProps = initializer.expression;
  return inputProps.properties.some((property) => {
    if (!ts.isPropertyAssignment(property)) return false;
    const name = namedProperty(property.name);
    return (
      (name === "aria-label" || name === "aria-labelledby") &&
      ts.isExpression(property.initializer) &&
      hasExpressionValue(property.initializer)
    );
  });
};

const hasAccessibleName = (opening: JsxOpening): boolean =>
  ["aria-label", "aria-labelledby", "labelId"].some((name) =>
    hasValue(jsxAttribute(opening, name)?.initializer),
  ) || hasInputPropName(opening);

const unnamedSelects = (sites: SelectSite[]): string[] =>
  sites.flatMap(({ opening, file, source }) => {
    if (hasAccessibleName(opening)) return [];
    const { line } = source.getLineAndCharacterOfPosition(
      opening.getStart(source),
    );
    const sourcePath =
      file === "fixture.tsx" ? file : relative(fileURLToPath(REPO_ROOT), file);
    return [`${sourcePath}:${line + 1}`];
  });

const objectProperty = (
  object: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | undefined => {
  const property = object.properties.find(
    (entry) =>
      ts.isPropertyAssignment(entry) && namedProperty(entry.name) === name,
  );
  return property && ts.isPropertyAssignment(property)
    ? property.initializer
    : undefined;
};

const hasNamedMenuList = (opening: JsxOpening): boolean => {
  const initializer = jsxAttribute(opening, "MenuProps")?.initializer;
  if (
    !initializer ||
    !ts.isJsxExpression(initializer) ||
    !initializer.expression
  ) {
    return false;
  }
  const expression = initializer.expression;
  if (
    ts.isCallExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "withSelectListboxLabel"
  ) {
    return hasExpressionValue(expression.arguments[1]);
  }
  if (!ts.isObjectLiteralExpression(expression)) return false;
  const slots = objectProperty(expression, "slotProps");
  if (!slots || !ts.isObjectLiteralExpression(slots)) return false;
  const list = objectProperty(slots, "list");
  if (!list || !ts.isObjectLiteralExpression(list)) return false;
  return ["aria-label", "aria-labelledby"].some((name) =>
    hasExpressionValue(objectProperty(list, name)),
  );
};

const unnamedSelectPopups = (sites: SelectSite[]): string[] =>
  sites.flatMap(({ opening, file, source }) => {
    if (
      hasValue(jsxAttribute(opening, "labelId")?.initializer) ||
      hasNamedMenuList(opening)
    ) {
      return [];
    }
    const { line } = source.getLineAndCharacterOfPosition(
      opening.getStart(source),
    );
    const sourcePath =
      file === "fixture.tsx" ? file : relative(fileURLToPath(REPO_ROOT), file);
    return [`${sourcePath}:${line + 1}`];
  });

const fixtureSites = (text: string): SelectSite[] =>
  selectSites(
    "fixture.tsx",
    `
      import { Select } from "@mui/material";
      import { Select as AliasedSelect } from "@mui/material/Select";
      import * as Mui from "@mui/material";
      ${text}
    `,
  );

describe("MUI Select accessible names", () => {
  it("names every imported MUI Select in desktop component sources", () => {
    const sites = sourceFiles().flatMap((file) =>
      selectSites(file, readFileSync(file, "utf8")),
    );
    expect(sites.length).toBeGreaterThan(15);
    expect(unnamedSelects(sites)).toEqual([]);
    expect(unnamedSelectPopups(sites)).toEqual([]);
  });

  it("recognizes a separate popup label even when the trigger uses aria-label", () => {
    const sites = fixtureSites(`
      <Select
        aria-label="Typing speed"
        MenuProps={withSelectListboxLabel({}, "Typing speed")}
      />
      <Select aria-label="Unlabelled popup" />
    `);
    expect(unnamedSelects(sites)).toEqual([]);
    expect(unnamedSelectPopups(sites)).toEqual(["fixture.tsx:10"]);
  });

  it("recognizes supported label routes and flags absent or empty ones", () => {
    const sites = fixtureSites(`
      <Select aria-label="Named directly" />
      <AliasedSelect labelId={labelId} />
      <Mui.Select aria-labelledby={titleId} />
      <Select inputProps={{ "aria-label": intl.formatMessage({ defaultMessage: "Language" }) }} />
      <Select />
      <Select aria-label="" />
      <Select labelId={undefined} />
      <Select inputProps={{ "aria-labelledby": " " }} />
    `);
    expect(unnamedSelects(sites)).toEqual([
      "fixture.tsx:10",
      "fixture.tsx:11",
      "fixture.tsx:12",
      "fixture.tsx:13",
    ]);
    expect(unnamedSelectPopups(sites)).toEqual([
      "fixture.tsx:6",
      "fixture.tsx:8",
      "fixture.tsx:9",
      "fixture.tsx:10",
      "fixture.tsx:11",
      "fixture.tsx:12",
      "fixture.tsx:13",
    ]);
  });
});
