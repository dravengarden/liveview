import type { Registration } from "../../catalog/definition.ts";
import { field } from "../../catalog/definition.ts";
import { object, oneOf, text } from "../../catalog/schema.ts";
import { language, shown, stateOf, words } from "./explore.domain.ts";
import { view } from "./explore.view.ts";

export default {
  layout(body, props) {
    const placement = props["controls"];
    let split = placement === "start" ? 0 : body.length;
    const children = body.map((child, index) => {
      if (child.kind !== "component" || child.name !== "chart") return child;
      if (!placement && field(child.props, "bound")) split = index + 1;
      if (field(child.props, "title") !== props["title"]) return child;
      if (!child.props || typeof child.props !== "object") return child;
      return { ...child, props: { ...child.props, sharedTitle: true } };
    });
    return { body: children.slice(0, split), tail: children.slice(split) };
  },
  entry: {
    name: "explore", version: 1, live: true, syntax: "directive", label: "title",
    description: "Change named inputs and follow the results in the same passage.",
    whenToUse: "Ask one question. Put one state fence inside the group. Controls follow the bound chart. Use controls=start or controls=end to move them.",
    props: object({ title: text("question", 120) }, { controls: oneOf(["start", "end"]) }), scope: true, content: { accepts: "markdown", min: 1 },
    examples: [{ title: "A slider", source: ":::explore How many seats?\n~~~state\ncontrols:\n  rows: { kind: slider, label: Rows, min: 1, max: 12, start: 4 }\nvalues: { seats: 'rows * 6' }\n~~~\nThere are **{{seats}}** seats.\n:::" }],
  },
  definition: {
    live: true, labels: words, view,
    describe({ props, lang }) {
      const controls = Object.values(stateOf(props).controls ?? {}).map(c => c.label + " " + shown(c, c.start, language(lang)));
      return { text: [field(props, "title"), ...controls].join("\n"), targets: [], problems: [] };
    },
    prepare({ props, lang }) {
      return { data: { lang: language(lang), names: Object.keys(stateOf(props).controls ?? {}) }, resources: [], problems: [] };
    },
  },
} satisfies Registration;
