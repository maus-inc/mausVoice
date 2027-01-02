import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Discovery is deliberately broader than a runtime inventory. Names such as
// `Picker` are candidates, not proof that a component opens an overlay.
const candidateName = (name) =>
  /(?:Dialog|Popover|Popper|Tooltip|Modal|Snackbar|Drawer|Picker|Menu|Select|Autocomplete)$/.test(
    name,
  ) ||
  [
    "MenuPopoverBuilder",
    "TipCard",
    "TipToaster",
    "VoiceTypingTipCard",
  ].includes(name);

const isDialogRole = (node) =>
  node &&
  ts.isStringLiteral(node) &&
  ["dialog", "alertdialog"].includes(node.text);

function collectImport(statement, info) {
  if (!ts.isImportDeclaration(statement) || !statement.importClause) return;
  const module = statement.moduleSpecifier.text;
  const clause = statement.importClause;
  if (clause.isTypeOnly) return;
  if (clause.name) {
    if (module === "react") info.reactNamespaces.add(clause.name.text);
    const name = module.startsWith("@mui/material/")
      ? module.slice("@mui/material/".length).split("/")[0]
      : clause.name.text;
    info.imports.set(clause.name.text, name);
  }
  collectBindings(clause.namedBindings, module, info);
}

function collectBindings(bindings, module, info) {
  collectNamespaceBinding(bindings, module, info);
  collectNamedBindings(bindings, module, info);
}

function collectNamespaceBinding(bindings, module, info) {
  if (!bindings || !ts.isNamespaceImport(bindings)) return;
  if (module === "react") info.reactNamespaces.add(bindings.name.text);
  if (module === "@mui/material") info.muiNamespaces.add(bindings.name.text);
}

function collectNamedBindings(bindings, module, info) {
  if (!bindings || !ts.isNamedImports(bindings)) return;
  for (const entry of bindings.elements) {
    if (entry.isTypeOnly) continue;
    const original = entry.propertyName?.text ?? entry.name.text;
    info.imports.set(entry.name.text, original);
    if (module === "react" && original === "createElement") {
      info.reactFactories.add(entry.name.text);
    }
  }
}

function resolveCandidate(name, info) {
  if (ts.isIdentifier(name)) {
    const original = info.imports.get(name.text) ?? name.text;
    return candidateName(original) ? original : null;
  }
  if (!ts.isPropertyAccessExpression(name)) return null;
  if (!ts.isIdentifier(name.expression)) return null;
  if (!info.muiNamespaces.has(name.expression.text)) return null;
  return candidateName(name.name.text) ? name.name.text : null;
}

function jsxRole(node, ast) {
  for (const prop of node.attributes.properties) {
    if (!ts.isJsxAttribute(prop) || prop.name.getText(ast) !== "role") continue;
    const value =
      prop.initializer && ts.isJsxExpression(prop.initializer)
        ? prop.initializer.expression
        : prop.initializer;
    if (isDialogRole(value)) return value.text;
  }
  return null;
}

function isReactFactory(expression, info) {
  if (ts.isIdentifier(expression))
    return info.reactFactories.has(expression.text);
  if (!ts.isPropertyAccessExpression(expression)) return false;
  return (
    ts.isIdentifier(expression.expression) &&
    info.reactNamespaces.has(expression.expression.text) &&
    expression.name.text === "createElement"
  );
}

function factoryRole(argument, ast) {
  if (!argument || !ts.isObjectLiteralExpression(argument)) return null;
  for (const prop of argument.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    if (prop.name.getText(ast).replace(/^["']|["']$/g, "") !== "role") continue;
    if (isDialogRole(prop.initializer)) return prop.initializer.text;
  }
  return null;
}

function visitJsx(node, info, add, ast) {
  const component = resolveCandidate(node.tagName, info);
  if (component) add(node, component, "jsx");
  else {
    const role = jsxRole(node, ast);
    if (role) add(node, role, "role");
  }
}

function visitCall(node, info, add, ast) {
  if (!node.arguments.length || !isReactFactory(node.expression, info)) return;
  const component = resolveCandidate(node.arguments[0], info);
  if (component) add(node, component, "createElement");
  else {
    const role = factoryRole(node.arguments[1], ast);
    if (role) add(node, role, "role");
  }
}

/** Return syntactic candidates, including aliases. This does not resolve exports. */
export function discoverOverlaySites(file, source) {
  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const info = {
    imports: new Map(),
    muiNamespaces: new Set(),
    reactNamespaces: new Set(),
    reactFactories: new Set(),
  };
  for (const statement of ast.statements) collectImport(statement, info);
  const sites = [];
  const add = (node, component, kind) => {
    const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    sites.push({ file, line: line + 1, component, kind });
  };
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      visitJsx(node, info, add, ast);
    }
    if (ts.isCallExpression(node)) visitCall(node, info, add, ast);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return sites;
}

export async function sourceFiles(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...(await sourceFiles(full)));
    else if (
      /\.(?:ts|tsx)$/.test(entry.name) &&
      !/\.(?:test|spec|stories|d)\.(?:ts|tsx)$/.test(entry.name)
    ) {
      result.push(full);
    }
  }
  return result.sort((a, b) => (a < b ? -1 : Number(a > b)));
}

async function main() {
  const desktop = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const root = path.resolve(desktop, "../..");
  const files = await sourceFiles(path.join(desktop, "src"));
  const sites = [];
  for (const full of files) {
    const relative = path.relative(root, full).split(path.sep).join("/");
    sites.push(...discoverOverlaySites(relative, await readFile(full, "utf8")));
  }
  console.log(JSON.stringify({ files: files.length, sites }, null, 2));
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
