import type { Registration } from "../../catalog/definition.ts";
import { field } from "../../catalog/definition.ts";
import { object, text } from "../../catalog/schema.ts";
import { note } from "./listing.view.ts";
import { labels, noteTitle } from "./title.ts";

export const at = {
  label: "lines", description: "One note on a line or range.",
  props: object({ lines: text("line numbers or ranges", 100) }), min: 1, max: 50, refs: { lines: "part" },
} as const;

export default {
  entry: {
    name: "at", child: true, syntax: "directive", version: 1, live: false, label: at.label, props: at.props,
    description: at.description, whenToUse: "Inside a listing. Count from one, including blank lines.", examples: [],
  },
  definition: { labels, live: false, view: note,
    describe({ props, lang }) {
      return { text: noteTitle(field(props, "lines"), labels[/^zh/i.test(lang) ? "zh" : "en"]), targets: [], problems: [] };
    },
  },
} satisfies Registration;
