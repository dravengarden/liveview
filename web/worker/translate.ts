import type { Inline, RawBlock, SourceBlock } from "liveview-renderer";
import type { ChartField, Document, Metric } from "liveview-renderer/expression";
import { parseProse } from "../src/components/viewers/interactive-view/prose.domain.ts";

// Build nodes, never Markdown. A label or cell containing a fence is still just text.
export function translate(doc: Document, line: number, lang: string): RawBlock | undefined {
  const body: SourceBlock[] = [];
  const data: Record<string, object> = Object.create(null);
  const controls: Record<string, object> = Object.create(null);
  const values: Record<string, string> = Object.create(null);
  const fence = (name: string, props: object): RawBlock =>
    ({ kind: "raw", name, head: "", body: JSON.stringify(props), line });
  for (const [name, set] of Object.entries(doc.data ?? {})) {
    if (set.values) data[name] = { rows: set.values };
    else {
      const filter = /^filter\(\s*(\w+)\s*,\s*(.+)\)$/s.exec(set.derived ?? "");
      if (!filter) return;
      data[name] = { of: filter[1], where: filter[2] };
    }
  }
  for (const [name, signal] of Object.entries(doc.signals ?? {})) {
    const { widget, init, derived } = signal;
    if (derived !== undefined) values[name] = derived;
    else if (widget?.type === "slider") {
      controls[name] = { kind: "slider", label: widget.label ?? name, min: widget.min, max: widget.max, step: widget.step, start: init };
    } else if (widget?.type === "segmented" || widget?.type === "select" || widget?.type === "radioGroup") {
      if (widget.options.some(o => o.value !== o.label)) return;
      controls[name] = { kind: "choice", label: widget.label ?? name, options: widget.options.map(o => o.label), start: init };
    } else return;
  }
  function prose(md: string): SourceBlock[] {
    return parseProse(md).map(({ inlines }) => ({
      kind: "paragraph", line,
      content: inlines.flatMap(({ kind, text }): Inline[] => {
        const parts: Inline[] = text.split(/(\{\{[^{}]+\}\})/g).filter(Boolean).map(part =>
          part.startsWith("{{") ? { kind: "raw", text: part, line } : { kind: "text", text: part });
        if (kind === "text") return parts;
        if (kind === "code") return [{ kind: "code", text }];
        return [{ kind: kind === "em" ? "emphasis" : "strong", children: parts }];
      }),
    }));
  }
  function results(items: Metric[]) {
    const fields = items.map(item => {
      const match = /^\{\{\s*(\w+)\s*\}\}([^{}]*)$/.exec(item.value);
      return match ? { label: item.label, value: match[1], unit: match[2]?.trim() || undefined } : undefined;
    });
    if (fields.every(Boolean)) body.push(fence("results", { items: fields }));
    else for (const item of items) body.push(...prose(item.label + " **" + item.value + "**"));
  }
  let title: string | undefined;
  const axis = ({ column, label }: ChartField) => ({ column, label });
  for (const block of doc.view ?? []) {
    if (block.block === "section") body.push(...prose(block.md));
    else if (block.block === "callout") {
      const kind = block.kind === "warning" || block.kind === "danger" ? "warning" : "note";
      body.push({ kind: "raw", line, name: "callout", head: "", preset: { kind }, body: prose(block.md) });
    } else if (block.block === "chart") {
      const m = block.mark;
      if (block.highlight || ("stacked" in m && m.stacked) || block.controls?.some(c => !c.signal)) return;
      if (m.chart !== "line" && m.chart !== "area" && m.chart !== "bar" && m.chart !== "barHorizontal") return;
      const x = axis(m.chart === "barHorizontal" ? m.category : m.x);
      const y = m.chart === "barHorizontal" ? [axis(m.value)] : m.y.map(axis);
      let marker, markerLabel;
      let dataset = block.data;
      for (const overlay of block.overlays ?? []) {
        if (overlay.overlay === "vLine" && !marker) {
          marker = overlay.value;
          markerLabel = overlay.label;
        } else if (overlay.overlay === "hLine" && m.chart === "line") {
          // A constant series shares the chart's domain, legend and table.
          const column = "reference" + y.length;
          const name = dataset + "_" + column;
          if (Object.hasOwn(data, name) || doc.data?.[block.data]?.columns?.[column]) return;
          data[name] = { of: dataset, add: { [column]: overlay.value } };
          dataset = name;
          y.push({ column, label: overlay.label });
        } else return;
      }
      title ??= block.title;
      body.push(fence("chart", { type: m.chart === "barHorizontal" ? "bar" : m.chart,
        title: block.title ?? (/^zh/.test(lang) ? "图表" : "Chart"), data: dataset, x, y, marker, markerLabel }));
      if (block.readouts?.length) {
        if (block.readouts.some(r => r.format)) return;
        results(block.readouts);
      }
    } else return;
  }
  body.unshift(fence("state", { data, values, controls }));
  return { kind: "raw", line, name: "explore", head: "", preset: { title: title ?? (/^zh/.test(lang) ? "试一试" : "Explore") }, body };
}
