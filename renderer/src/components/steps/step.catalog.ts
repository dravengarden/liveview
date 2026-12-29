import type { Registration } from "../../catalog/definition.ts";
import { field } from "../../catalog/definition.ts";
import { object, text } from "../../catalog/schema.ts";
import { item } from "./steps.view.ts";

export const step = { description: "One step.", label: "title", props: object({ title: text("what to do", 120) }), min: 2, max: 12 };

export default {
  entry: { name: "step", child: true, syntax: "directive", version: 1, live: false,
    description: step.description, whenToUse: "Within steps or a walkthrough. Give each step a title and body.",
    props: step.props, label: "title", examples: [] },
  definition: {
    live: false, labels: {}, view: item,
    describe({ props, lang }) {
      const title = String(field(props, "title") ?? "");
      const n = field(props, "position");
      const spoken = /^zh/i.test(lang) ? "第 " + n + " 步。" + title : "Step " + n + ". " + title;
      return { text: title, spoken, targets: [], problems: [] };
    },
  },
} satisfies Registration;
