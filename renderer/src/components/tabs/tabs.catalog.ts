import type { Registration } from "../../catalog/definition.ts";
import { object } from "../../catalog/schema.ts";
import { tab } from "./tab.catalog.ts";
import { view } from "./tabs.view.ts";

export default {
  entry: {
    name: "tabs", version: 1, live: true, syntax: "directive", props: object({}), children: { tab },
    description: "Several ways to do the same thing.",
    whenToUse: "Offer alternatives such as languages or platforms. Use a list for consecutive steps.",
    examples: [{ title: "Two languages", source: ":::tabs\n:::tab JavaScript\n```js\nconsole.log(42)\n```\n:::tab Python\n```python\nprint(42)\n```\n:::" }],
  },
  definition: {
    live: true, view, labels: { en: "Alternatives", zh: "可选方式" },
    describe: () => ({ text: "", spoken: "", targets: [], problems: [] }),
  },
} satisfies Registration;
