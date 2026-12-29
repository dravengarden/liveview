import assert from "node:assert/strict";
import { test } from "bun:test";
import { render } from "liveview-renderer";
import type { Document } from "liveview-renderer/expression";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const fixture: Document = {
  interactiveView: 1,
  signals: {
    limit: { type: "number", init: 2, widget: { type: "slider", label: "Limit", min: 1, max: 4 } },
    double: { type: "number", derived: "limit * 2" },
  },
  data: { samples: { columns: { time: "number", count: "number" }, values: [{ time: 1, count: 4 }, { time: 2, count: 3 }] } },
  view: [
    { block: "section", md: "A **sample** of {{limit}} readings." },
    {
      block: "chart", data: "samples", title: "Readings", controls: [{ signal: "limit" }],
      mark: { chart: "line", x: { column: "time" }, y: [{ column: "count" }] },
      overlays: [{ overlay: "hLine", value: "limit", label: "Threshold" }],
      readouts: [{ label: "Twice", value: "{{double}}" }],
    },
  ],
};

const fence = (doc: Document) => "~~~interactive-view\n" + JSON.stringify(doc) + "\n~~~";
// Exercise the same boundary as the SQLite publisher, including lazy routing.
function publish(source: string): Awaited<ReturnType<typeof render>> {
  const worker = fileURLToPath(new URL("../../../../worker/main.ts", import.meta.url));
  const result = execFileSync(process.execPath, [worker], {
    input: JSON.stringify({ source, lang: "en" }) + "\n", encoding: "utf8",
  });
  const [header, reply] = result.trim().split("\n");
  assert.ok(header && reply);
  assert.equal(JSON.parse(header).contract, 4);
  return JSON.parse(reply);
}

test("translate a checked fence in a fold without running the old viewer", () => {
  const page = publish(":::fold Read\n" + fence(fixture) + "\n:::");
  assert.deepEqual(page.problems, []);
  for (const name of ["chart", "explore", "results"]) assert.ok(page.html.includes('data-component="' + name + '@1"'));
  assert.match(page.html, /<dd>4<\/dd>/);
  assert.match(page.html, /<td>1<\/td><td>4<\/td><td>2<\/td>/);
  assert.doesNotMatch(page.html, /data-view=/);
  assert.ok(page.blocks.blocks.some(b => b.line === 2));
});

test("retained views publish initial prose and tables, with escaped source and distinct ids", () => {
  const view = fence({ ...fixture, view: [...fixture.view!, { block: "panel", title: "<b>Title</b>", children: [
    { block: "table", data: "samples" },
  ] }] });
  const page = publish(view + "\n\n" + view);
  assert.deepEqual(page.problems, []);
  assert.equal(page.html.match(/data-component="interactive-view@1"/g)?.length, 2);
  assert.equal(new Set(page.blocks.blocks.map(b => b.id)).size, 2);
  assert.match(page.html, /&lt;b&gt;Title&lt;\/b&gt;/);
  assert.match(page.html, /<td>1<\/td><td>4<\/td>/);
  assert.match(page.html, /2 readings/);
});

test("a malformed or unknown fence reports its opening line and leaves the next view usable", () => {
  const page = publish("Before\n\n~~~interactive-view\n{\n~~~\n\n" +
    fence({ interactiveView: 2, view: [] }) + "\n\n" + fence(fixture));
  assert.deepEqual(page.problems.map(p => [p.level, p.line]), [["information", 3], ["information", 7]]);
  assert.match(page.html, /line 3/);
  assert.match(page.html, /line 7/);
  assert.match(page.html, /data-explore/);
});

test("a host catalog preserves ordinary chapters", async () => {
  const text = "## Heading\n\n:::callout\nRead first.\n:::\n\n~~~js\nconst n = 4\n~~~";
  assert.deepEqual(publish(text), JSON.parse(JSON.stringify(await render(text, { lang: "en" }))));
});

test("an initially empty plot retains the control and the other blocks", () => {
  const page = publish(fence({ ...fixture, data: {
    samples: { columns: { time: "number", count: "number" }, values: [] },
  } }));
  assert.match(page.html, /data-view=/);
  assert.match(page.html, /no data available/);
  assert.match(page.html, /Limit/);
});

test("an unavailable table leaves the rest of a parsed view in place", () => {
  const page = publish(fence({ ...fixture, view: [
    { block: "input", signal: "limit" }, { block: "table", data: "absent" },
  ] }));
  assert.match(page.html, /data-view=/);
  assert.match(page.html, /data is unavailable/);
  assert.match(page.html, /Limit/);
});
