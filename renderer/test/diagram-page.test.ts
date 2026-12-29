import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { catalog } from "../src/catalog/entry.ts";
import { diagram } from "../src/components/diagram/diagram.ts";
import { render, renderTree, toHtml } from "../src/entry.ts";
import { interResources } from "../src/fonts/entry.ts";
import { previewPage } from "../tools/preview-page.ts";
import { milliseconds } from "./bench.ts";
import { EXAMPLES } from "./diagram-examples.ts";

const fence = (source: string) => "~~~mermaid\n" + source + "\n~~~";
const options = { lang: "zh-CN" };

test("ordinary pages and examples of diagram syntax never load the diagram definition or Mermaid", () => {
  const script = `
    import { render } from "./src/entry.ts";
    const loaded = () => Object.keys(require.cache).some(p =>
      p.includes("/node_modules/mermaid/") || p.includes("/src/components/diagram/"));
    await render("Text", {lang: "en"});
    await render("~~~~text\\n~~~mermaid\\nExample\\n~~~~", {lang: "en"});
    console.log(loaded());
    await render("~~~mermaid\\nflowchart TD\\n A --> B\\n~~~", {lang: "en"});
    console.log(loaded());
  `;
  const output = execFileSync(process.execPath, ["-e", script], {
    cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8",
  });
  assert.equal(output.trim(), "false\ntrue");
});

test("published SVGs match both standalone drawings and keep their targets, text and labels", async () => {
  const source = "flowchart LR\n A[Clouds] --> B[Rain] --> C[Streams] --> D[River] --> E[Sea]";
  const input = { props: { source }, lang: options.lang };
  const { data } = await diagram.prepare(input);
  const description = await diagram.describe(input);
  assert.ok(data?.narrow);
  const page = await renderTree(fence(source), options);
  assert.deepEqual(page.problems, []);
  const record = page.blocks.blocks[0]!;
  assert.equal(record.kind, "component");
  assert.equal(record.tag, "figure");
  assert.equal(record.text, description.text);
  assert.deepEqual(record.targets, description.targets);
  assert.deepEqual(page.components?.[record.id]?.data, data);
  const direct = diagram.view({ ...input, data, root: {}, labels: diagram.labels.zh, slot: () => assert.fail() });
  const svg = /<svg\b[\s\S]*?<\/svg>/g;
  const html = toHtml(page.tree);
  assert.deepEqual(html.match(svg), toHtml({ children: [direct] }).match(svg));
  assert.equal(html.match(svg)?.length, 2);
  assert.match(html, /data-open="打开图表"/);
  assert.equal((await render(fence(source), { ...options, catalog })).html, html);
});

test("an unsupported drawing keeps source and leaves its neighbours usable", async () => {
  const source = 'pie\n "North" : 1';
  const good = fence("flowchart TD\n A --> B");
  const result = await render([good, fence(source), good].join("\n"), options);
  assert.deepEqual(result.problems.map(p => [p.code, p.line]), [["DIAGRAM_NOT_READ", 6]]);
  assert.match(result.html, /pie\n &quot;North&quot; : 1/);
  assert.equal(result.html.match(/data-component="diagram@1"/g)?.length, 2);
});

test("diagram styles, viewer and the exact Inter file are available offline", async () => {
  for (const name of ["base", "theme"]) {
    const css = await readFile(new URL("../src/" + name + ".css", import.meta.url), "utf8");
    assert.ok(css.includes("./components/diagram/" + name + ".css"));
    if (name === "theme") assert.ok(css.includes("./fonts/inter.css"));
  }
  const result = await render(fence(EXAMPLES.flowchart), options);
  const preview = await previewPage(result);
  assert.match(preview, /\.dg-stage/);
  assert.match(preview, /--doc-dg-hue/);
  const bytes = await readFile(new URL(import.meta.resolve(interResources[1])));
  assert.ok(preview.includes("data:font/woff2;base64," + bytes.toString("base64")));
  assert.match(preview, /data:text\/javascript;base64,/);
  assert.doesNotMatch(preview, /<script src=|<link rel=|@import /);
});

test("publishing many diagrams scales with their count", { timeout: 60_000 }, async () => {
  const page = async (n: number) => {
    const source = Array.from({ length: n }, (_, i) => fence("flowchart LR\n A[Port " + i + "] --> B")).join("\n");
    const result = await render(source, options);
    assert.deepEqual(result.problems, []);
    assert.equal(result.blocks.blocks.length, n);
  };
  let small = Infinity;
  let large = Infinity;
  await page(1);
  for (let round = 0; round < 5; round++) {
    small = Math.min(small, await milliseconds(() => page(10)));
    large = Math.min(large, await milliseconds(() => page(40)));
    if (round && large <= small * 8) break;
  }
  assert.ok(large <= small * 8, String(large / small));
});
