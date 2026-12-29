import type { Registration } from "../../catalog/definition.ts";
import { list, object, text } from "../../catalog/schema.ts";
import { format, input } from "./results.domain.ts";
import { view } from "./results.view.ts";
import type { Input } from "../../contract/component.domain.ts";

function values({ props, lang }: Input) {
  const { items, bound } = input(props);
  return items.map(item => ({ label: item.label, text: format(item, bound?.[item.value], /^zh/i.test(lang) ? "暂无结果" : "Not available") }));
}

export default {
  entry: {
    name: "results", version: 1, syntax: "fence", live: true, needsScope: true,
    description: "Show one to four numbers that follow the controls.",
    whenToUse: "Name a slider or calculated value for each item. Put the most important result first.",
    props: object({ items: list(object({ label: text("name", 40), value: text("number in this scope") },
      { digits: { type: "integer", minimum: 0, maximum: 10 }, unit: text("unit", 16) }), { min: 1, max: 4 }) }),
    refs: { "items.*.value": "number" },
    examples: [{ title: "Capacity", source: ":::explore Seats\n~~~state\ncontrols:\n  rows: { kind: slider, label: Rows, min: 1, max: 8, start: 3 }\nvalues: { seats: 'rows * 4' }\n~~~\n~~~results\nitems: [{ label: Capacity, value: seats, unit: seats }]\n~~~\n:::" }],
  },
  definition: {
    live: true, labels: { en: "Not available", zh: "暂无结果" }, view,
    describe: props => ({ text: values(props).map(item => item.label + " " + item.text).join("\n"), targets: [], problems: [] }),
    prepare: props => ({ data: values(props), problems: [], resources: [] }),
  },
} satisfies Registration;
