import { test } from "bun:test";
import assert from "node:assert/strict";
import { AtomRegistry } from "effect/reactivity";
import { renderToStaticMarkup } from "react-dom/server";
import { BlocksView } from "./blocks.view.tsx";
import { mountDocument } from "./interactive-view.model.ts";
import { parseInteractiveDocument, type ResolvedBlock } from "./resolve.domain.ts";
import type { Block, Document } from "liveview-renderer/expression";

const document = (view: Block[]): Document => ({
  interactiveView: 1,
  data: {
    rows: {
      columns: { region: "string", n: "integer" },
      values: Array.from({ length: 120 }, (_, i) => ({ region: i % 2 ? "South" : "North", n: i })),
    },
    picked: { derived: "filter(rows, region == where)" },
    remote: { columns: { n: "number" }, source: "missing.parquet" },
  },
  signals: {
    where: { type: "string", init: "North", from: { chart: "map", select: "region" } },
    count: { type: "integer", init: 2, widget: { type: "numberInput", min: 0, max: 9 } },
    twice: { type: "integer", derived: "count * 2" },
  },
  view,
});

function mount(view: Block[]) {
  const mounted = mountDocument(document(view));
  const registry = AtomRegistry.make();
  registry.mount(mounted.blocks);
  return {
    blocks: () => registry.get(mounted.blocks),
    act: (action: Parameters<typeof registry.set<void, Parameters<typeof mounted.act.write>[1]>>[1]) =>
      registry.set(mounted.act, action),
  };
}
const block = <K extends ResolvedBlock["block"]>(
  blocks: readonly ResolvedBlock[],
  at: number,
  kind: K,
): Extract<ResolvedBlock, { block: K }> => {
  const found = blocks[at];
  assert.equal(found?.block, kind);
  return found as Extract<ResolvedBlock, { block: K }>;
};

test("a write reaches derived signals and datasets in the same state", () => {
  const { blocks, act } = mount([
    { block: "metric", label: "Twice", value: "{{twice}}" },
    { block: "table", data: "picked" },
  ]);
  assert.equal(block(blocks(), 0, "metric").metric.value, "4");
  assert.equal(block(blocks(), 1, "table").rows[0]?.[0], "North");
  act({ type: "set", signal: "count", value: 5 });
  act({
    type: "pickDatum",
    selection: { signal: "where", column: "region" },
    row: { region: "South" },
  });
  assert.equal(block(blocks(), 0, "metric").metric.value, "10");
  assert.equal(block(blocks(), 1, "table").rows[0]?.[0], "South");
});

test("two copies of a document never share their signals", () => {
  const view: Block[] = [{ block: "metric", label: "Count", value: "{{count}}" }];
  const [a, b] = [mount(view), mount(view)];
  a.act({ type: "set", signal: "count", value: 7 });
  assert.equal(block(a.blocks(), 0, "metric").metric.value, "7");
  assert.equal(block(b.blocks(), 0, "metric").metric.value, "2");
});

test("a number being typed stays as typed until the value changes from elsewhere", () => {
  const { blocks, act } = mount([{ block: "input", signal: "count" }]);
  const text = (): string => {
    const { widget } = block(blocks(), 0, "input");
    assert.ok(widget.type === "numberInput");
    return widget.text;
  };
  const control = block(blocks(), 0, "input").widget.id;
  const type = (value: string): void =>
    act({ type: "typeNumber", control, signal: "count", text: value, min: 0, max: 9 });
  type("-");
  assert.equal(text(), "-");
  type("12");
  assert.equal(text(), "12");
  act({ type: "endTyping", control });
  assert.equal(text(), "9");
  type("4.");
  act({ type: "reset", signals: ["count"] });
  assert.equal(text(), "2");
});

test("one failing block becomes a tile and leaves its siblings alone", () => {
  const { blocks } = mount([
    { block: "table", data: "remote" },
    { block: "metricGroup" } as unknown as Block,
    { block: "input", signal: "twice" },
    { block: "table", data: "rows" },
  ]);
  assert.deepEqual(blocks().map((b) => b.block), ["failed", "failed", "failed", "table"]);
  const table = block(blocks(), 3, "table");
  assert.equal(table.rows.length, 100);
  assert.equal(table.more, "+ 20 more rows");
});

test("a document that cannot be shown says why", () => {
  const message = (content: string | null): string => {
    const parsed = parseInteractiveDocument(content);
    assert.equal(parsed.ok, false);
    return parsed.ok ? "" : parsed.message;
  };
  assert.match(message(null), /empty/);
  assert.match(message("{"), /invalid JSON/);
  assert.match(message("null"), /malformed/);
  assert.match(message('{"interactiveView":2}'), /newer reader \(schema v2\)/);
});

test("blocks render their finished values and escape authored text", () => {
  const { blocks } = mount([
    { block: "section", md: "## Title\n\nCount is **{{count}}** <script>" },
    { block: "input", signal: "count" },
  ]);
  const html = renderToStaticMarkup(
    <BlocksView blocks={blocks()} plotVersions={{}} onAction={() => undefined} resumes={0} coarsePointer={false} />,
  ).replace(/<style[^>]*>.*?<\/style>/gs, "");
  assert.match(html, /Title/);
  assert.match(html, /<strong>2<\/strong>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<input[^>]*value="2"/);
});
