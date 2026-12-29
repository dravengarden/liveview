// What the package may depend on. It is installed outside this repository too, so
// it must not lean on anything beside it.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path/posix";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** What this package installs. All are public, with a licence as free as its own. */
const ALLOWED = [
  "@shikijs/core",
  "@shikijs/engine-javascript",
  "@shikijs/langs",
  "katex",
  "mdast-util-from-markdown",
  "mdast-util-gfm-autolink-literal",
  "mdast-util-gfm-strikethrough",
  "mdast-util-gfm-table",
  "mdast-util-gfm-task-list-item",
  "mermaid",
  "micromark-core-commonmark",
  "micromark-extension-cjk-friendly",
  "micromark-extension-cjk-friendly-gfm-strikethrough",
  "micromark-extension-gfm-autolink-literal",
  "micromark-extension-gfm-table",
  "micromark-extension-gfm-task-list-item",
  "micromark-util-sanitize-uri",
  "parse5",
  "yaml",
];

/** The page is built without one, so any host can use it. */
const FRAMEWORKS = /^(?:react|preact|vue|svelte|solid-js|lit|@angular|@builder\.io|effect|@effect|@emotion|@mui)(?:-|\/|$)/;

/** Types that a declared package brings with it. */
const TYPES_ONLY = new Set(["mdast", "micromark-util-types"]);

/** Folders whose content is an argument of `core`, never known to it. */
const DEFAULTS = ["src/components/", "src/catalog/", "src/languages/"];

/** Names that would tie a rule to a browser, a process or a moment. */
const AMBIENT = new Set([
  "document", "window", "navigator", "location", "localStorage", "sessionStorage", "indexedDB", "globalThis", "fetch",
  "WebSocket", "XMLHttpRequest", "requestAnimationFrame", "process", "Bun", "Date", "performance", "crypto",
]);

interface Import {
  readonly specifier: string;
  readonly typeOnly: boolean;
}

interface Source {
  readonly path: string;
  readonly imports: readonly Import[];
  readonly ambient: readonly string[];
  /** Variables of the module that a call could change for the next one. */
  readonly shared: readonly string[];
}

function read(path: string, text: string): Source {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const imports: Import[] = [];
  const ambient: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const typeOnly = ts.isImportDeclaration(node)
        ? node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
        : node.isTypeOnly;
      imports.push({ specifier: (node.moduleSpecifier as ts.StringLiteral).text, typeOnly });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      imports.push({ specifier: node.argument.literal.getText().slice(1, -1), typeOnly: true });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      // An address that is computed cannot be checked, so it never passes.
      const specifier = argument && ts.isStringLiteralLike(argument) ? argument.text : "(computed)";
      imports.push({ specifier, typeOnly: false });
    } else if (ts.isIdentifier(node) && AMBIENT.has(node.text) && !isMemberName(node) && !isGivenDate(node)) {
      ambient.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const shared = file.statements.filter(ts.isVariableStatement)
    .filter(({ declarationList }) => (declarationList.flags & ts.NodeFlags.Const) === 0)
    .map(({ declarationList }) => declarationList.declarations.map(({ name }) => name.getText()).join());
  return { path, imports, ambient, shared };
}

/** A property or member that only shares its name with a global. */
const isMemberName = ({ parent, text }: ts.Identifier): boolean =>
  (ts.isPropertyAccessExpression(parent) && parent.name.text === text) ||
  ((ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name.getText() === text);

/** `new Date(text)` reads what it is given; only without an argument is it the present. */
const isGivenDate = ({ parent, text }: ts.Identifier): boolean =>
  text === "Date" && ts.isNewExpression(parent) && (parent.arguments?.length ?? 0) > 0;

/** Folders that import nothing from outside, so that any host can use them alone. */
const ALONE = [
  { folder: "src/contract/", why: "the contract has no dependencies" },
  { folder: "src/expression/", why: "the expression language has no dependencies" },
];

const packageOf = (specifier: string): string =>
  specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

/** Every rule that a source breaks, as text. */
function violations(source: Source, known: ReadonlySet<string>): readonly string[] {
  const { path } = source;
  const isDomain = path.endsWith(".domain.ts");
  const alone = ALONE.find(({ folder }) => path.startsWith(folder));
  return [
    ...source.imports.flatMap(({ specifier, typeOnly }) => {
      const say = (why: string): string => `${path} imports ${specifier}: ${why}`;
      if (!specifier.startsWith(".")) {
        if (alone) return [say(alone.why)];
        if (isDomain) return [say("a domain module imports only domain modules")];
        const name = packageOf(specifier);
        return ALLOWED.includes(name) || (typeOnly && TYPES_ONLY.has(name)) ? [] : [say("not a declared dependency")];
      }
      const target = normalize(join(dirname(path), specifier));
      if (!known.has(target)) return [say("not a file of the package's source")];
      return [
        ...(target.endsWith("entry.ts") ? [say("entry files are for other packages")] : []),
        ...(isDomain && !target.endsWith(".domain.ts") ? [say("a domain module imports only domain modules")] : []),
        ...(alone && !target.startsWith(alone.folder) ? [say(alone.why)] : []),
        ...(path.startsWith("src/core/") && DEFAULTS.some((folder) => target.startsWith(folder))
          ? [say("the core takes its defaults as arguments")]
          : []),
      ];
    }),
    ...source.ambient.map((name) => `${path} uses ${name}: the same input gives the same output`),
    ...source.shared.map((name) => `${path} keeps ${name} between calls: each call has its own state`),
  ];
}

/** Modules that can reach themselves through their imports. */
function inCycles(sources: readonly Source[]): readonly string[] {
  const targets = new Map(sources.map(({ path, imports }) => [
    path,
    imports.map(({ specifier }) => normalize(join(dirname(path), specifier))),
  ]));
  return [...targets.keys()].filter((start) => {
    const reached = new Set<string>();
    const queue = [...targets.get(start) ?? []];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (reached.has(next)) continue;
      reached.add(next);
      queue.push(...targets.get(next) ?? []);
    }
    return reached.has(start);
  });
}

async function sources(): Promise<readonly Source[]> {
  const paths = (await readdir(join(ROOT, "src"), { recursive: true }))
    .filter((path) => /(?<!\.test)\.tsx?$/.test(path)).map((path) => `src/${path}`).sort();
  return Promise.all(paths.map(async (path) => read(path, await readFile(join(ROOT, path), "utf8"))));
}

test("the source imports only itself and declared public packages", async () => {
  const all = await sources();
  const known = new Set(all.map(({ path }) => path));
  assert.ok(known.has("src/core/render.ts") && known.has("src/contract/entry.ts") && known.has("src/expression/entry.ts"));
  assert.deepEqual(all.flatMap((source) => violations(source, known)), []);
  assert.deepEqual(inCycles(all), []);
});

test("the declared dependencies are the allowed ones, from the registry", async () => {
  const manifest = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as {
    readonly dependencies: Readonly<Record<string, string>>;
    readonly devDependencies: Readonly<Record<string, string>>;
  };
  assert.deepEqual(Object.keys(manifest.dependencies), ALLOWED);
  const names = [...Object.keys(manifest.dependencies), ...Object.keys(manifest.devDependencies)];
  assert.deepEqual(names.filter((name) => FRAMEWORKS.test(name)), []);
  for (const [name, range] of Object.entries(manifest.dependencies)) {
    assert.match(range, /^\^?\d+\.\d+\.\d+$/, name);
  }
});

test("the lock file names no registry of the machine that wrote it", async () => {
  const lock = await readFile(join(ROOT, "../bun.lock"), "utf8");
  const hosts = [...lock.matchAll(/"https?:\/\/([^/"]+)/g)].map(([, host = ""]) => host);
  assert.deepEqual([...new Set(hosts)], ["github.com"]);
});

test("the checks detect each kind of violation", () => {
  const known = new Set(["src/core/a.ts", "src/core/a.domain.ts", "src/expression/a.domain.ts", "src/entry.ts", "src/languages/rust.ts"]);
  const count = (path: string, text: string): number => violations(read(path, text), known).length;
  assert.equal(count("src/core/b.ts", 'import type { Text } from "mdast";\nimport "parse5";\nimport "./a.ts";'), 0);
  assert.equal(count("src/expression/b.domain.ts", 'import "./a.domain.ts"; new Date("2020-01-01");'), 0);
  assert.equal(count("src/core/b.ts", "const { document } = page; page.fetch(); const x = { process: 1 };"), 1);
  for (
    const [path, text] of [
      ["src/core/b.ts", 'import "../../../web/src/brand.ts";'],
      ["src/core/b.ts", 'export * from "../../test/a.ts";'],
      ["src/core/b.ts", 'import "lodash";'],
      ["src/core/b.ts", 'import type { ReactNode } from "react";'],
      ["src/core/b.ts", 'import { a } from "mdast";'],
      ["src/core/b.ts", 'import "node:fs";'],
      ["src/core/b.ts", "await import(name);"],
      ["src/core/b.ts", 'import "../languages/rust.ts";'],
      ["src/core/b.ts", 'import "../entry.ts";'],
      ["src/core/b.domain.ts", 'import "./a.ts";'],
      ["src/core/b.domain.ts", 'import "react";'],
      ["src/contract/b.ts", 'import "react";'],
      ["src/contract/b.ts", 'import type { A } from "../core/a.domain.ts";'],
      ["src/core/b.ts", "let count = 0;"],
      ["src/core/b.ts", "Date.now();"],
      ["src/core/b.ts", "new Date();"],
      ["src/expression/b.ts", 'import { useState } from "react";'],
      ["src/expression/b.ts", 'import type { Block } from "../core/a.domain.ts";'],
      ["src/expression/b.domain.ts", 'document.querySelector("a");'],
      ["src/expression/b.domain.ts", 'globalThis["fetch"]("a");'],
    ] as const
  ) {
    assert.equal(count(path, text), 1, text);
  }
  assert.deepEqual(
    inCycles([read("src/a.ts", 'import type { B } from "./b.ts";'), read("src/b.ts", 'export * from "./a.ts";')]),
    ["src/a.ts", "src/b.ts"],
  );
});
