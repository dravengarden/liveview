import assert from "node:assert/strict";
import { test } from "node:test";
import { render, renderTree } from "../src/entry.ts";
import { parseMarkdown } from "../src/core/parse-markdown.ts";
import { createCatalog, type CatalogEntry, type Registration } from "../src/catalog/entry.ts";
import { registrations } from "../src/catalog/registry.gen.ts";
import { syntax } from "../src/catalog/syntax.ts";
import { list, object, text } from "../src/catalog/schema.ts";
import { titled } from "../src/catalog/definition.ts";
import { openScope, startOf, read, reduce } from "../src/catalog/scope.domain.ts";
import cases from "./catalog-cases.json" with { type: "json" };

test("the catalog's examples pass through the real page and speak", async () => {
  for (const { entry } of registrations) for (const { source } of entry.examples) {
    const page = await render(source, { lang: "en" });
    assert.deepEqual(page.problems, []);
    assert.match(page.html, /data-kind="component"/);
    assert.ok(page.blocks.blocks.some(b => b.text));
  }
});

test("alerts, folds and aliases preserve reading order in both languages", async () => {
  for (const [alert, tone] of Object.entries({ NOTE: "note", TIP: "note", IMPORTANT: "key", CAUTION: "warning", WARNING: "warning" })) {
    const page = await render("> [!" + alert + "]\n> **Body**\n\n:::prereq\nRead first\n:::", { lang: "zh-CN" });
    assert.deepEqual(page.problems, []);
    assert.ok(page.html.includes('data-tone="' + tone + '"'));
    assert.deepEqual(page.blocks.blocks.slice(1).map(b => b.text), ["Body", "开始之前", "Read first"]);
  }
  const sameLine = await render("> [!NOTE] Short text.", { lang: "en" });
  assert.deepEqual(sameLine.blocks.blocks.map(b => b.text), ["Note", "Short text."]);
  const page = await render("<details open><summary>A</summary>Body</details>", { lang: "en" });
  assert.deepEqual(page.problems, []);
  assert.match(page.html, /<details [^>]*open=""/);
  assert.deepEqual(page.blocks.blocks.map(b => b.text), ["A", "Body"]);
});

test("report independent author errors together, including the likely spelling", async () => {
  const page = await render(":::callot\nX\n:::\n:::callout {kind=warnin titel=hi}\nY\n:::\n```state\n{}\n```", { lang: "en" });
  assert.deepEqual(page.problems.map(p => p.line), [1, 4, 4, 7]);
  assert.deepEqual(page.problems.slice(0,3).map(p => p.hint), ["Did you mean callout?", "Did you mean warning?", "Did you mean title?"]);
  assert.equal(page.problems[3]?.code, "outside-scope");
});

// Test entries exercise the cross-component rules independently of the built-in scope owner.
const title = text("title", 120);
const step = { label: "title", props: object({ title }), min: 2, max: 12, description: "One part" };
const axis = object({ column: title, label: title });
function stub(name: string, fields: Partial<CatalogEntry>): Registration {
  return titled({ name, version: 1, live: false, syntax: "directive", description: name, whenToUse: name,
    examples: [], props: object({}), ...fields }, ({ root, slot }) => ({
      type: "element", tagName: "section", properties: root, children: fields.content ? [slot("body")] : [],
    }));
}
const testCatalog = createCatalog({
  ...syntax, containers: { ...syntax.containers, steps: ["step"], walkthrough: ["step"], explore: [], chart: [] },
  fences: [...syntax.fences, "results", "chart"],
}, [
  ...registrations,
  stub("explore", { label: "title", props: object({ title }), scope: true, content: { accepts: "markdown", min: 1 } }),
  stub("steps", { children: { step } }), stub("step", { child: true }),
  stub("walkthrough", { label: "title", props: object({ title }), content: { accepts: "diagram", min: 1 },
    children: { step: { ...step, props: object({ title, on: title }), refs: { on: "diagram-node" } } } }),
  stub("results", { needsScope: true, syntax: "fence", props: object({ items: list(object({ value: title, label: title }), { min: 1, max: 4 }) }),
    refs: { "items.*.value": "number" } }),
  stub("chart", { label: "title", syntax: "both", oneOf: ["data","content"], content: { accepts: "table", min: 1 },
    props: object({ title, type: title }, { x: axis, y: list(axis, { min: 1, max: 4 }), data: title, marker: title }),
    refs: { data: "dataset", "x.column": "column", "y.*.column": "column", marker: "number" } }),
]);

test("shared catalog conformance cases, including YAML path locations and diagram targets", async () => {
  for (const c of cases) {
    const parsed = parseMarkdown(c.source, undefined, testCatalog);
    const { problems } = await testCatalog.read(parsed.blocks, "en");
    assert.deepEqual([...parsed.problems(), ...problems].map(p => p.line + " " + p.code), c.expect, c.name);
  }
});

test("scopes resolve filtered columns, bind initial values and leave surrounding text literal", async () => {
  const source = "{{up}}\n:::explore Q\n```state\ndata:\n  s: { rows: [{ t: 1, h: 2 }] }\nvalues:\n  up: count(filter(s, h > 0).h)\n```\n{{up | round(1)}}\n```results\nitems: [{label: yes, value: up}]\n```\n:::\n{{up}}";
  const page = await renderTree(source, { lang: "en", catalog: testCatalog });
  assert.deepEqual(page.problems, []);
  assert.deepEqual(page.blocks.blocks.filter(b => b.kind === "prose").map(b => b.text), ["{{up}}", "1", "{{up}}"]);
  assert.deepEqual(Object.values(page.components ?? {}).find(c => c.name === "results")?.props,
    { items: [{ label: "yes", value: "up" }], bound: { up: 1 } });
  const bad = await render(source.replace("h >", "x >"), { lang: "en", catalog: testCatalog });
  assert.equal(bad.problems[0]?.code, "unknown-name");
  const scope = openScope({ controls: { n: { kind: "slider", label: "N", start: 2, min: 1, max: 5 } }, values: { twice: "2*n" } });
  const start = startOf(scope);
  const next = reduce(scope, start, { type: "set", name: "n", value: 4 });
  assert.equal(read(scope, next).number("twice"), 8);
  assert.equal(read(scope, start).number("twice"), 4);
});
