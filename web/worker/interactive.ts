import { element, type ComponentBlock, type ComponentDefinition, type Json, type SourceBlock } from "liveview-renderer";
import { catalog } from "liveview-renderer/components";
import { buildSpec, computeValues, initialState, kernelOf } from "liveview-renderer/expression";
import { parseInteractiveDocument, resolveDocument, type ResolvedBlock } from "../src/components/viewers/interactive-view/resolve.domain.ts";
import { translate } from "./translate.ts";

type Table = {
  readonly title: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

function table({ title, columns, rows }: Table) {
  return element("div", { "data-scroll": "", tabindex: 0 }, element("table", {},
    element("caption", {}, title),
    element("thead", {}, element("tr", {}, columns.map(name => element("th", { scope: "col" }, name)))),
    element("tbody", {}, rows.map(row => element("tr", {}, row.map(value => element("td", {}, value)))))));
}

function summary(blocks: readonly ResolvedBlock[], lines: string[], tables: Table[]): void {
  for (const b of blocks) {
    switch (b.block) {
      case "failed": throw new Error("Invalid block");
      case "panel": case "stack": case "columns":
        if (b.block === "panel") lines.push(b.title);
        summary(b.children, lines, tables);
        break;
      case "tabs":
        for (const tab of b.tabs) {
          lines.push(tab.title);
          summary(tab.children, lines, tables);
        }
        break;
      case "section": case "callout":
        lines.push(...b.prose.map(p => p.inlines.map(i => i.text).join("")));
        break;
      case "chart": case "chartGroup":
        if (b.block === "chartGroup") lines.push(b.title);
        for (const plot of b.block === "chart" ? [b.plot] : b.plots) {
          if (plot.kind === "empty") throw new Error("Invalid chart");
          lines.push(plot.title);
        }
        for (const m of b.dock.readouts) lines.push(m.label + " · " + m.value);
        break;
      case "metric": case "metricGroup":
        for (const m of b.block === "metric" ? [b.metric] : b.metrics) lines.push(m.label + " · " + m.value);
        break;
      case "table":
        tables.push({ title: "", columns: b.columns, rows: b.rows });
        break;
      case "input": lines.push(b.widget.label);
    }
  }
}

// Only the worker creates these props. The static representation is independent
// of the live tree so printing always sees the original values.
interface Snapshot {
  readonly source: string;
  readonly lines: string[];
  readonly tables: Table[];
  readonly height: number;
}

const snapshot = (props: Json) => props as unknown as Snapshot;
export const definition: ComponentDefinition = {
  live: true, labels: {},
  describe: ({ props }) => ({ text: snapshot(props).lines.join("\n"), targets: [], problems: [] }),
  view({ root, props }) {
    const { source, lines, tables, height } = snapshot(props);
    return element("section", { ...root, "data-view": source, style: "--view-height:" + height + "px" },
      element("div", { "data-initial": "" }, lines.map(line => element("p", {}, line)), tables.map(table)));
  },
};

export async function adapt(source: string, line: number, lang: string): Promise<SourceBlock | undefined> {
  const parsed = parseInteractiveDocument(source);
  if (!parsed.ok || parsed.doc.interactiveView !== 1 || !Array.isArray(parsed.doc.view) || !parsed.doc.view.length) return;
  const { doc } = parsed;
  const spec = buildSpec(doc);
  const start = initialState(spec);
  const kernel = kernelOf(spec, start.base, computeValues(spec, start.base));
  const blocks = resolveDocument(doc, kernel, start.drafts);
  const lines: string[] = [];
  const tables: Table[] = [];
  summary(blocks, lines, tables);
  const node = translate(doc, line, lang);
  if (node) {
    const result = await catalog.read([node], lang);
    if (!result.problems.length && result.blocks[0]?.kind === "component") return result.blocks[0];
  }
  for (const title of Object.keys(doc.data ?? {})) {
    const set = kernel.data(title);
    if (!set?.rows) return;
    const columns = Object.keys(set.columns);
    if (!columns.length && set.rows[0]) columns.push(...Object.keys(set.rows[0]));
    tables.push({ title, columns, rows: set.rows.map(row => columns.map(key => String(row[key] ?? ""))) });
  }
  const plots = blocks.reduce((n, b) => n + (b.block === "chart" ? 1 : b.block === "chartGroup" ? b.plots.length : 0), 0);
  const height = plots > 1 ? 1140 : plots ? lines.length > 4 ? 820 : 640 : 640;
  return { kind: "component", name: "interactive-view", version: 1, line, slots: {},
    props: { source, lines: lines.filter(Boolean), tables, height } } satisfies ComponentBlock;
}
