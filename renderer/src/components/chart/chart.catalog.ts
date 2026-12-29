import type { Registration } from "../../catalog/definition.ts";
import { list, object, oneOf, text } from "../../catalog/schema.ts";
import { input, plot } from "./chart.domain.ts";
import { words } from "../explore/explore.domain.ts";
import { view } from "./chart.view.ts";

const axis = object({ column: text("column name") }, { label: text("axis or series name with unit", 60) });
const labels = {
  en: { ...words.en, lang: "en", data: "Show the data", empty: "No data for these settings" },
  zh: { ...words.zh, lang: "zh", data: "查看数据", empty: "当前设置下没有可用数据" },
};

export default {
  entry: {
    name: "chart", version: 1, live: true, syntax: "both", label: "title",
    description: "A line, area or grouped bar chart with a data table.",
    whenToUse: "Name a dataset and its x and y columns in a scope, or supply a Markdown table. Axis labels are optional. Use markerLabel to name the reference line.",
    props: object({ title: text("what the chart shows", 120), type: oneOf(["line", "area", "bar"]) }, {
      markerLabel: text("reference line label", 20), data: text("dataset"), x: axis, y: list(axis, { min: 1, max: 4 }), marker: text("name of a numeric value on the horizontal axis"),
    }),
    refs: { data: "dataset", "x.column": "column", "y.*.column": "column", marker: "number" },
    content: { accepts: "table", min: 0 }, oneOf: ["data", "content"],
    examples: [{ title: "Fixed values", source: ":::chart Seeds per tray {type=bar}\n| Tray | Seeds |\n| --- | --- |\n| A | 12 |\n| B | 19 |\n:::" }],
  },
  definition: {
    labels, live: true, view,
    describe({ props, lang }) {
      const p = input(props);
      const zh = /^zh/i.test(lang);
      const problems = (p.data && (!p.x || !p.y || !p.bound)) || (!p.data && (p.x || p.y || p.marker)) ? [{
        level: "error" as const, line: 1, column: 1, code: "chart-source",
        message: "Use a table alone or a named dataset with x and y columns inside a scope.",
      }] : [];
      if (p.table && (p.table.length > 501 || (p.table[0]?.length ?? 0) < 2 || (p.table[0]?.length ?? 0) > 5)) {
        return { text: p.title, targets: [], problems: [{
          level: "error", line: 1, column: 1, code: "chart-table",
          message: "Expected up to 500 rows and one to four series.",
        }] };
      }
      const model = plot(p);
      const { columns, table } = model;
      const empty = labels[zh ? "zh" : "en"].empty;
      const text = [p.title, ...(model.empty ? [empty] : [columns, ...table].map(row => row.join(" ")))].join("\n");
      const spoken = model.empty || p.type === "bar" ? text : p.title + ". " + model.series.map(({ label }, i) =>
        label + " " + table[0]![i+1] + (zh ? " 到 " : " to ") + table.at(-1)![i+1]).join(", ");
      return { text, spoken, problems, targets: table.map((row, i) => ({ key: "row:" + (i + 1), label: row.join(" ") })) };
    },
    prepare: ({ props }) => ({ data: plot(input(props)), resources: [], problems: [] }),
  },
} satisfies Registration;
