import type { Registration } from "../../catalog/definition.ts";
import { object } from "../../catalog/schema.ts";
import { step } from "./step.catalog.ts";
import { view } from "./steps.view.ts";

export default {
  entry: { name: "steps", version: 1, syntax: "directive", live: false, props: object({}), children: { step },
    description: "A procedure with a title and Markdown for each step.",
    whenToUse: "Use for a sequence with examples, code or callouts in the steps.",
    examples: [{ title: "Planting", source: ":::steps\n:::step Prepare the soil\nLoosen the top layer.\n:::step Sow\nCover the seeds lightly.\n:::" }] },
  definition: { labels: {}, live: false, view, slotTags: { items: "ol" },
    describe: () => ({ text: "", spoken: "", targets: [], problems: [] }) },
} satisfies Registration;
