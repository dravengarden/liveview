import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Catalog, type ComponentBlock, type ComponentDefinition, type Problem,
  element, readBlocks, render, renderTree, toHtml,
} from "../src/entry.ts";
import { renderComponent } from "../src/testing/entry.ts";
import { catalog, note } from "./external-component.ts";
import { milliseconds } from "./bench.ts";

const options = { lang: "en", catalog };
const sample: ComponentBlock = {
  kind: "component", name: "note", version: 1, line: 8, props: "Title",
  slots: { body: [{ kind: "paragraph", line: 9, content: [{ kind: "text", text: "Still here" }] }] },
};
const error: Problem = { level: "error", code: "bad-data", message: "Invalid input", line: 2, column: 3 };

test("external catalog composes nested slots, code, images and formulas in reading order", async () => {
  const source = ':::note A "title"\nInside\n:::note B\n![Leaf](leaf.svg)\n:::\n```ts\nconst a = 3\n```\n$x$\n:::';
  const page = await render(source, options);
  assert.deepEqual(page.problems, []);
  assert.deepEqual(page.blocks.blocks.map(b => [b.line, b.text]), [
    [1, 'A "title"'], [2, "Inside"], [3, "B"], [4, "Leaf"], [6, "const a = 3"], [9, "\uFFFC"],
  ]);
  assert.deepEqual(page.resources, [{ path: "leaf.svg", hash: null }]);
  assert.match(page.html, /^<aside data-block=/);
  assert.match(page.html, /data-token="keyword"/);
  assert.match(page.html, /data-formula/);
  assert.equal(page.blocks.blocks[1]?.id, (await render("Inside", options)).blocks.blocks[0]?.id);
});

test("raw heads, sibling children, nested fences and values arrive unaltered", async () => {
  const raw: string[] = [];
  const values: string[] = [];
  const custom: Catalog = {
    ...catalog, containers: { note: ["part"] }, fences: ["card"],
    async read(tree) {
      const blocks = readBlocks(tree, {
        block: (node, body) => {
          raw.push(node.name + ":" + node.head);
          return { ...sample, line: node.line, props: typeof node.body === "string" ? node.body : node.head, slots: { body } };
        },
        value: text => {
          values.push(text);
          return text === "{{stay}}" ? undefined : { kind: "value", text: "42", source: text };
        },
      });
      return { blocks, problems: [] };
    },
  };
  const expression = '{{x * "a" | join(", ") + $a$ + \\b}}';
  const page = await render([
    ":::note Top", ":::part One", expression, ":::part Two", "```card \"Hello\"",
    "{{code}}", ":::", "```", ":::", "", "| Name |", "| --- |", "| {{n \\| f}} |",
    "", "`{{skip}}` $a+{{x}}$ {{stay}}", "", "> ```card", "> example", "> ```",
  ].join("\n"), { ...options, catalog: custom });
  assert.deepEqual(page.problems, []);
  assert.deepEqual(raw, ["part:One", 'card:"Hello"', "part:Two", "note:Top", "card:"]);
  assert.deepEqual(values, [expression, "{{n | f}}", "{{stay}}"]);
  assert.match(page.html, /data-value=".*&quot;.*">42/);
  assert.match(page.html, /{{stay}}/);
  assert.deepEqual(page.blocks.blocks.slice(0, 6).map(b => b.text), ["Top", "One", "42", "Two", "{{code}}\n:::", "Name\n42"]);
});

test("failed descriptions skip preparation and report relative lines once", async () => {
  let prepared = 0;
  const result = await renderComponent({
    ...note,
    describe: () => ({ text: "Readable", targets: [], problems: [error] }),
    prepare() { prepared++; throw Error(); },
  }, sample, "en");
  assert.equal(prepared, 0);
  assert.deepEqual(result.problems, [{ ...error, line: 9 }]);
  assert.match(toHtml(result.tree), /Readable.*Still here/);
});

test("one failed component never loses its slots or siblings", async () => {
  for (const change of [
    { describe() { throw Error(); } },
    { prepare() { throw Error(); } },
    { prepare: () => ({ problems: [error], resources: [], data: null }) },
    { view() { throw Error(); } },
    { view: ({ slot }) => element("div", {}, slot("body")) },
    { view: ({ root }) => element("div", root, "lost") },
    { view: ({ root, slot }) => element("div", root, slot("body"), slot("body")) },
    { describe: () => ({ text: "Title", problems: [], targets: [{ key: "missing", label: "Lost" }] }) },
  ] satisfies Partial<ComponentDefinition>[]) {
    const page = await render(":::note Title\nStill here\n:::\nAfter", {
      ...options, catalog: { ...catalog, get: () => ({ ...note, ...change }) },
    });
    assert.equal(page.problems.length, 1);
    assert.match(page.html, /data-fallback=.*Title.*Still here[\s\S]*After/);
    assert.equal(page.html.match(/Still here/g)?.length, 1);
  }
  const unknown = await render(":::note Unknown\nStill here\n:::", {
    ...options, catalog: { ...catalog, get: () => undefined },
  });
  assert.match(unknown.html, /Unknown.*Still here/);
  assert.equal(unknown.problems[0]?.level, "error");
});

test("parallel preparation preserves source order, data, labels, targets and a single view pass", async () => {
  const views: string[] = [];
  let release = () => {};
  const first = new Promise<void>(resolve => { release = resolve; });
  const live: ComponentDefinition = {
    live: true, labels: { zh: "标题" },
    describe: ({ props }) => ({
      text: String(props), spoken: "", targets: [{ key: "part", label: "Name" }], problems: [],
    }),
    async prepare({ props }) {
      if (props === "A") await first;
      else release();
      return { data: props, resources: [{ path: String(props), hash: null }], problems: [] };
    },
    view({ root, slot, labels, data }) {
      views.push(String(data));
      return element("article", root, element("b", { "data-target": "part" }, String(labels), String(data)), slot("body"));
    },
  };
  const page = await renderTree(":::note A\n:::\n:::note B\n:::", { lang: "zh-CN", catalog: { ...catalog, get: () => live } });
  assert.deepEqual(page.problems, []);
  assert.deepEqual(views, ["A", "B"]);
  assert.deepEqual(page.resources.map(r => r.path), ["A", "B"]);
  const record = page.blocks.blocks[0]!;
  assert.equal(record.tag, "article");
  assert.equal(record.spoken, "");
  assert.equal(record.targets[0]?.key, "part");
  assert.equal(page.components?.[record.id]?.data, "A");
  assert.match(toHtml(page.tree), /data-component="note@1".*标题A/);
});

test("many components and deep slots scale with the document", { timeout: 60_000 }, async () => {
  for (const part of [":::note Title\nBody\n:::\n", ":::note Deep\n".repeat(80) + "Text\n" + ":::\n".repeat(80)]) {
    const count = Math.ceil(12000 / part.length);
    const run = (n: number) => render(part.repeat(n), options);
    assert.deepEqual((await run(1)).problems, []);
    let small = Infinity;
    let large = Infinity;
    for (let round = 0; round < 5; round++) {
      small = Math.min(small, await milliseconds(() => run(count)));
      large = Math.min(large, await milliseconds(() => run(count * 4)));
      if (large <= 8 * Math.max(small, 4) && round) break;
    }
    assert.ok(large <= 8 * Math.max(small, 4), String(large / small));
  }
  const overflow = await render(":::note Deep\n".repeat(2000) + "Body\n" + ":::\n".repeat(2000), options);
  assert.equal(overflow.problems[0]?.code, "component-syntax");
  assert.match(overflow.html, /Body/);
});

test("host-supplied slots receive the same publishing work as parsed slots", async () => {
  const result = await renderComponent(note, {
    ...sample,
    slots: { body: [
      { kind: "listing", line: 9, column: 1, language: "ts", meta: "", text: "const count = 2" },
      { kind: "math", line: 10, column: 1, display: true, source: "$$2^3$$", tex: "2^3" },
    ] },
  }, "en");
  assert.deepEqual(result.problems, []);
  const html = toHtml(result.tree);
  assert.match(html, /data-token="keyword"/);
  assert.match(html, /data-formula/);
});
