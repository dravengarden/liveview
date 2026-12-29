import { object, oneOf, text } from "../../catalog/schema.ts";
import type { Registration } from "../../catalog/definition.ts";
import { labels, titleOf } from "./title.ts";
import { view } from "./callout.view.ts";

export default {
  entry: {
    name: "callout", version: 1, live: false, syntax: "directive", label: "title",
    description: "Set aside a key point, a note, a prerequisite or a warning.",
    whenToUse: "Use key for the central idea and warning for a costly mistake. Keep ordinary paragraphs in the flow.",
    aliases: { prereq: { kind: "prereq" } },
    props: object({}, { kind: oneOf(["key", "note", "prereq", "warning"], "defaults to note"),
      title: text("replaces the standard label", 80) }),
    content: { accepts: "markdown", min: 1 },
    examples: [{ title: "A warning", source: ":::callout Save a copy {kind=warning}\nThe next step replaces the file.\n:::" }],
  },
  definition: { live: false, labels, view,
    describe: ({ props, lang }) => ({ text: titleOf(props, labels[/^zh(?:-|$)/i.test(lang) ? "zh" : "en"]), targets: [], problems: [] }),
  },
} satisfies Registration;
