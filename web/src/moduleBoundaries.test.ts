import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path/posix";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

// Domain modules (`*.domain.ts`) are the vocabulary every layer may share, so
// they must stay plain TypeScript: no framework, no I/O, no other local module.
// The renderer's tests hold the same for the one package entry they may import.
// Import cycles would drag one layer's runtime into another through a type, so
// the whole source tree must stay acyclic, type-only imports included.

const ROOT = fileURLToPath(new URL("./", import.meta.url));

/** Ambient capabilities a domain module must not reach for. */
const IO_GLOBALS = new Set([
  "fetch",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "WebSocket",
  "window",
  "document",
  "navigator",
]);
/** The one package entry that holds rules as plain as a domain module. */
const PLAIN_ENTRY = "liveview-renderer/expression";
const GLOBAL_OBJECTS = new Set(["globalThis", "self", "window"]);

interface Module {
  /** Specifiers of every static, type-only, dynamic and `import("…")` type import. */
  imports: string[];
  /** I/O globals referenced as values. */
  globals: string[];
}

function parse(path: string, text: string): Module {
  const file = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const imports: string[] = [];
  const globals: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        imports.push(node.moduleSpecifier.text);
      }
    } else if (ts.isImportTypeNode(node)) {
      if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        imports.push(node.argument.literal.text);
      }
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];
      if (argument && ts.isStringLiteralLike(argument)) imports.push(argument.text);
    } else if (ts.isIdentifier(node) && IO_GLOBALS.has(node.text) && readsGlobal(node)) {
      globals.push(node.text);
    } else if (
      ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) &&
      GLOBAL_OBJECTS.has(node.expression.text) && ts.isStringLiteralLike(node.argumentExpression) &&
      IO_GLOBALS.has(node.argumentExpression.text)
    ) {
      globals.push(node.argumentExpression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { imports, globals };
}

/** Whether an identifier names the ambient global, not a member called the same. */
function readsGlobal(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return ts.isIdentifier(parent.expression) && GLOBAL_OBJECTS.has(parent.expression.text);
  }
  const isMemberName =
    (ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) || ts.isMethodSignature(parent) ||
      ts.isMethodDeclaration(parent)) && parent.name === node;
  return !isMemberName;
}

/** The local module a specifier names, or null for packages and assets. */
function resolveLocal(from: string, specifier: string, known: (path: string) => boolean): string | null {
  const base = specifier.startsWith("@/")
    ? normalize(specifier.slice(2))
    : specifier.startsWith(".")
    ? normalize(join(dirname(from), specifier))
    : null;
  if (base === null) return null;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`];
  return candidates.find(known) ?? null;
}

/** Every group of modules that can reach each other (Tarjan), sorted. */
function importCycles(graph: ReadonlyMap<string, readonly string[]>): string[][] {
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const open = new Set<string>();
  const cycles: string[][] = [];
  const visit = (node: string): void => {
    const index = order.size;
    order.set(node, index);
    low.set(node, index);
    stack.push(node);
    open.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!order.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node)!, low.get(next)!));
      } else if (open.has(next)) {
        low.set(node, Math.min(low.get(node)!, order.get(next)!));
      }
    }
    if (low.get(node) !== index) return;
    const group = stack.splice(stack.indexOf(node));
    for (const member of group) open.delete(member);
    if (group.length > 1 || graph.get(node)?.includes(node)) cycles.push(group.sort());
  };
  for (const node of graph.keys()) if (!order.has(node)) visit(node);
  return cycles;
}

/** Why a domain module is not framework-free and side-effect-free. */
function domainViolations(path: string, text: string, known: (path: string) => boolean): string[] {
  const { imports, globals } = parse(path, text);
  return [
    ...imports
      .filter((specifier) => specifier !== PLAIN_ENTRY && !resolveLocal(path, specifier, known)?.endsWith(".domain.ts"))
      .map((specifier) => `${path} imports ${specifier}`),
    ...globals.map((name) => `${path} uses ${name}`),
  ];
}

async function sources(): Promise<Map<string, string>> {
  const paths = (await readdir(ROOT, { recursive: true }))
    .filter((path) => /\.tsx?$/.test(path))
    .sort();
  return new Map(
    await Promise.all(
      paths.map(async (path) => [path, await readFile(join(ROOT, path), "utf8")] as const),
    ),
  );
}

test("web sources have no import cycles, type-only imports included", async () => {
  const files = await sources();
  const known = (path: string): boolean => files.has(path);
  const graph = new Map(
    [...files].map(([path, text]) => [
      path,
      parse(path, text).imports.flatMap((specifier) => resolveLocal(path, specifier, known) ?? []),
    ]),
  );
  // Guard against a resolver that silently finds nothing.
  assert.ok(graph.get("main.tsx")?.includes("App.tsx"));
  assert.deepEqual(importCycles(graph), []);
});

test("domain modules import only domain modules and perform no I/O", async () => {
  const files = await sources();
  const known = (path: string): boolean => files.has(path);
  const domains = [...files].filter(([path]) => path.endsWith(".domain.ts"));
  assert.ok(domains.length > 0);
  assert.deepEqual(domains.flatMap(([path, text]) => domainViolations(path, text, known)), []);
});

test("the boundary checks detect each kind of violation", () => {
  const known = (path: string): boolean =>
    ["audio/a.domain.ts", "audio/b.domain.ts", "audio/player.tsx", "types/index.ts"].includes(path);
  const check = (text: string): string[] => domainViolations("audio/a.domain.ts", text, known);

  assert.deepEqual(check('import type { B } from "./b.domain";\nexport * from "@/audio/b.domain.ts";'), []);
  assert.deepEqual(check("export interface Deps { fetch: () => void }\nexport const run = (d: Deps) => d.fetch();"), []);
  assert.deepEqual(check('import { parseExpr } from "liveview-renderer/expression";'), []);
  for (
    const violation of [
      'import { render } from "liveview-renderer";',
      'import type { BlockRecord } from "liveview-renderer/contract";',
      'import { parseExpr } from "liveview-renderer/expression/expr.domain.ts";',
      'import { parseExpr } from "../../../renderer/src/expression/entry.ts";',
      'import type { Track } from "./player";',
      'export type { Track } from "@/audio/player";',
      'export type V = import("@/types").V;',
      'export const lazy = () => import("./player");',
      'import { useState } from "react";',
      'import type { Theme } from "@mui/material/styles";',
      'export const load = () => fetch("/api");',
      'export const load = () => globalThis.fetch("/api");',
      'export const read = () => globalThis["localStorage"];',
      'export const read = () => localStorage.getItem("k");',
      'export const read = () => sessionStorage.length;',
      'export const open = () => indexedDB.open("db");',
      'export const open = () => new WebSocket("ws://x");',
    ]
  ) {
    assert.equal(check(violation).length, 1, violation);
  }

  assert.deepEqual(
    importCycles(new Map([["a", ["b"]], ["b", ["c"]], ["c", ["b"]], ["d", ["d"]], ["e", ["a"]]])),
    [["b", "c"], ["d"]],
  );
});
