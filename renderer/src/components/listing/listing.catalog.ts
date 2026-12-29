import { titled } from "../../catalog/definition.ts";
import { object, text } from "../../catalog/schema.ts";
import { guide } from "../../parts/guide.view.ts";
import { at } from "./at.catalog.ts";

const registration = titled({
  name: "listing", version: 1, live: true, syntax: "directive", label: "title",
  description: "One code block with notes on its lines.",
  whenToUse: "Keep the code intact. Put each explanation under an at marker with a line number or range.",
  props: object({}, { title: text("what the code does", 120) }), content: { accepts: "code", min: 1 }, children: { at },
  examples: [{ title: "A running total", source: ":::listing Counting\n```js title=\"count.js\" {2}\nlet n = 0\nn++\n```\n:::at 1\nStart at zero.\n:::at {lines=2}\nAdd one.\n:::" }],
}, guide);
export default { ...registration, definition: { ...registration.definition, slotTags: { items: "ol" } } } as const;
