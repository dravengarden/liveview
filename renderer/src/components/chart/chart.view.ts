import type { ComponentDefinition } from "../../contract/component.domain.ts";
import type { Chart, Plot } from "./chart.domain.ts";
import { element } from "../../core/html.ts";
import { disclosure } from "../../parts/units.ts";

export const view: ComponentDefinition["view"] = ({ root, props, data, labels }) => {
  // SAFETY: these are this entry's checked props, prepared model and labels.
  const { bound, table: _table, ...config } = props as unknown as Chart;
  const m = data as Plot;
  const words = labels as { data: string; empty: string };
  const plot = element("svg", { width: "100%", height: m.height, "aria-hidden": "true", overflow: "visible" },
    element("g", { "data-levels": "" }, m.levels.map(({ at, text }) =>
      element("text", { x: -8, y: at, dy: ".35em", "text-anchor": "end" }, text))),
    element("svg", { width: "100%", height: "100%", viewBox: "0 0 100 100", preserveAspectRatio: "none", overflow: "visible" },
      element("path", { "data-zero": "", d: m.zero, stroke: "currentColor", "vector-effect": "non-scaling-stroke" }),
      m.series.map((series, i) => element("g", { "data-series": i },
        element("path", { "data-shade": "", d: series.shade, fill: "currentColor", opacity: .12 }),
        element("path", { "data-path": "", d: series.path, fill: config.type === "bar" ? "currentColor" : "none",
          stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round",
          "stroke-dasharray": ["none", "7 4", "1 4", "7 3 1 3"][i], "vector-effect": "non-scaling-stroke" }))),
      element("path", { "data-marker": "", d: m.marker < 0 ? "" : "M" + m.marker + " 0V100",
        stroke: "currentColor", "stroke-dasharray": "3 3", "vector-effect": "non-scaling-stroke" })),
    m.ticks.map(({ at, text }, i) => element("text", { "data-tick": "", x: at + "%", y: m.height + 21,
      "text-anchor": ["start", "middle", "end"][i] }, text)));
  const table = element("div", { "data-scroll": "", tabindex: 0 }, element("table", {},
    element("thead", {}, element("tr", {}, m.columns.map(label => element("th", { scope: "col" }, label)))),
    element("tbody", {}, m.table.map((row, i) => element("tr", { "data-target": "row:" + (i+1) },
      row.map(value => element("td", {}, value)))))));
  return element("figure", { ...root, "data-chart": config.type,
    ...(bound ? { "data-follows": "", "data-props": JSON.stringify(config) } : {}) },
    element("figcaption", {}, config.title),
    element("p", { "data-empty": "", hidden: !m.empty }, words.empty),
    element("div", { "data-plot": "", "data-chrome": "", role: "img", "aria-label": m.summary, hidden: m.empty },
      element("div", { "data-key": "" }, config.type === "bar" && m.series.length === 1 ? m.columns[0] ?? "" : m.series.map(({ label, value }, i) => element("span", { "data-series": i },
        ["━", "┅", "···", "┅·"][i]!, " ", label, " ", element("strong", {}, value)))),
      plot, element("div", { "data-axis": "" }, config.type === "bar" ? m.columns.slice(1).join(" · ") : m.columns[0] ?? "")),
    disclosure({ hidden: m.empty }, words.data, table));
};
