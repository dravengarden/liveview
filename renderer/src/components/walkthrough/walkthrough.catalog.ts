import { titled } from "../../catalog/definition.ts";
import { object, text } from "../../catalog/schema.ts";
import { guide } from "../../parts/guide.view.ts";

const registration = titled({
  name: "walkthrough", version: 1, live: true, syntax: "directive", label: "title",
  description: "Explain one diagram or code listing in order.",
  whenToUse: "Give each step an on attribute with node ids or code line numbers and ranges. Separate several with spaces.",
  props: object({ title: text("what the walkthrough explains", 120) }),
  content: { accepts: "diagram-or-code", min: 1 },
  children: { step: { label: "title", description: "One explanation.",
    props: object({ title: text("what happens", 80), on: text("node ids or lines") }),
    refs: { on: "part" }, min: 2, max: 9 } },
  examples: [
    { title: "A diagram", source: ":::walkthrough Water cycle\n```mermaid\nflowchart LR\n  A[Cloud] --> B[Rain]\n```\n:::step Gather {on=A}\nDroplets collect.\n:::step Fall {on=\"A B\"}\nHeavy drops fall.\n:::" },
    { title: "Code", source: ":::walkthrough A greeting\n```js\nconst name = 'Sky'\nconsole.log(name)\n```\n:::step Name {on=1}\nChoose a name.\n:::step Print {on=2}\nWrite it out.\n:::" },
  ],
}, guide);
export default { ...registration, definition: { ...registration.definition, slotTags: { items: "ol" } } } as const;
