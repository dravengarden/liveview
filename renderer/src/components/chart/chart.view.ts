import type { ComponentDefinition } from "../../contract/component.domain.ts";
import { controls, type Words } from "../../parts/controls.view.ts";
import type { Chart, Plot } from "./chart.domain.ts";
import { element } from "../../core/html.ts";
import { disclosure } from "../../parts/units.ts";

export const view: ComponentDefinition["view"] = ({ root, props, data, labels }) => {
  // SAFETY: these are this entry's checked props, prepared model and labels.
  const { bound, table: _table, controls: fields, ...config } = props as unknown as Chart;
  const m = data as Plot;
  const words = labels as unknown as Words & { lang: "en" | "zh"; data: string; empty: string };
  const plot = element("svg", { width: "100%", height: m.height, "aria-hidden": "true", overflow: "visible" },
    config.markerLabel ? element("text", { "data-marker-label": "", x: Math.max(0, m.marker) + "%", y: -10,
      visibility: m.marker < 0 ? "hidden" : "visible", "text-anchor": m.marker < 33 ? "start" : m.marker > 67 ? "end" : "middle" }, config.markerLabel) : [],
    element("g", { "data-levels": "" }, m.levels.map(({ at, text }) =>
      element("text", { x: -8, y: at, dy: ".35em", "text-anchor": "end" }, text))),
    element("svg", { width: "100%", height: "100%", viewBox: "0 0 100 100", preserveAspectRatio: "none", overflow: "visible" },
      element("path", { "data-grid": "", d: m.grid, stroke: "currentColor", opacity: .17, "vector-effect": "non-scaling-stroke" }),
      element("path", { "data-zero": "", d: m.zero, stroke: "currentColor", "vector-effect": "non-scaling-stroke" }),
      m.series.map((series, i) => element("g", { "data-series": i },
        element("path", { "data-shade": "", d: series.shade, fill: "currentColor", opacity: .12 }),
        element("path", { "data-path": "", d: series.path, fill: config.type === "bar" ? "currentColor" : "none",
          stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round",
          "stroke-dasharray": ["none", "7 4", "1 4", "7 3 1 3"][i], "vector-effect": "non-scaling-stroke" }))),
      element("path", { "data-marker": "", d: m.marker < 0 ? "" : "M" + m.marker + " 0V100",
        stroke: "currentColor", "stroke-dasharray": "3 3", "vector-effect": "non-scaling-stroke" })),
    element("g", { "data-ticks": "" }, m.ticks.map(({ at, text, minor }) => element("text", {
      x: at + "%", y: m.height + 21,
      "text-anchor": at === 0 ? "start" : at === 100 ? "end" : "middle", "data-minor": minor }, text))));
  const table = element("div", { "data-scroll": "", tabindex: 0 }, element("table", {},
    element("thead", {}, element("tr", {}, m.columns.map(label => element("th", { scope: "col" }, label)))),
    element("tbody", {}, m.table.map((row, i) => element("tr", { "data-target": "row:" + (i+1) },
      row.map(value => element("td", {}, value)))))));
  const values = disclosure({ hidden: m.empty }, words.data, table);
  return element("figure", { ...root, "data-chart": config.type,
    ...(bound ? { "data-follows": "", "data-props": JSON.stringify(config) } : {}) },
    config.sharedTitle ? [] : element("figcaption", {}, config.title),
    element("p", { "data-empty": "", hidden: !m.empty }, words.empty),
    element("div", { "data-plot": "", "data-chrome": "", role: "img", "aria-label": m.summary, hidden: m.empty },
      element("div", { "data-key": "" }, m.series.length === 1 ? (config.type === "bar" ? m.columns[0] : m.columns[1]) ?? "" : m.series.map(({ label, value }, i) => element("span", { "data-series": i },
        ["━", "┅", "···", "┅·"][i]!, " ", label || String(i + 1), " ", element("strong", {}, value)))),
      plot, element("div", { "data-axis": "" }, config.type === "bar" ? m.columns.slice(1).filter(Boolean).join(" · ") : m.columns[0] ?? "")),
    controls(fields, words.lang, words), values);
};
