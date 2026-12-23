// The files a package's JavaScript refers to by relative path. `tsc` emits
// JavaScript only, so a stylesheet or worker a build step forgot to copy leaves
// every declared entrypoint in place and breaks when it is loaded. The source is
// parsed, not searched, so generator templates and comments never count.
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript";

const JAVASCRIPT = /\.[cm]?js$/;

/** The specifier when `node` is `import`/`export … from "…"` or `import("…")`. */
function importSpecifier(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  const isDynamicImport = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
  return isDynamicImport ? node.arguments[0] : undefined;
}

function isImportMetaUrl(node) {
  return (
    node !== undefined &&
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "url" &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  );
}

/** The first argument when `node` is `new URL("…", import.meta.url)`. */
function moduleUrlSpecifier(node) {
  if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== "URL") {
    return undefined;
  }
  return isImportMetaUrl(node.arguments?.[1]) ? node.arguments[0] : undefined;
}

/** `specifier` as a path in the package, or undefined when it is not a relative literal. */
function packagePath(from, specifier) {
  if (specifier === undefined || !ts.isStringLiteralLike(specifier)) return undefined;
  if (!/^\.\.?\//.test(specifier.text)) return undefined;
  return posix.join(posix.dirname(from), specifier.text.replace(/[?#].*$/, ""));
}

/**
 * A URL may name a directory, or look above the package for the workspace a
 * source checkout sits in. Neither is a file the package has to ship.
 */
function isShippedFile(path) {
  return path !== undefined && !path.endsWith("/") && path !== "." && path !== ".." && !path.startsWith("../");
}

function referencesOf(path, text) {
  const references = [];
  const visit = (node) => {
    const imported = packagePath(path, importSpecifier(node));
    if (imported !== undefined) references.push(imported);
    const located = packagePath(path, moduleUrlSpecifier(node));
    if (isShippedFile(located)) references.push(located);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS));
  return references;
}

/** The relative files the packed JavaScript refers to that `entries` does not hold. */
export function missingReferencedFiles(root, entries) {
  const present = new Set(entries.map(({ path }) => path));
  const missing = new Set();
  for (const path of present) {
    if (!JAVASCRIPT.test(path)) continue;
    for (const reference of referencesOf(path, readFileSync(join(root, path), "utf8"))) {
      if (!present.has(reference)) missing.add(reference);
    }
  }
  return [...missing].sort();
}
