import { titled } from "../../catalog/definition.ts";
import { object, text } from "../../catalog/schema.ts";
import { panel } from "./tabs.view.ts";

export const tab = {
  description: "One alternative.", label: "title", props: object({ title: text("short name for the alternative", 80) }),
  min: 2, max: 5,
};

export default titled({
  name: "tab", version: 1, live: false, child: true, syntax: "directive", label: tab.label,
  description: tab.description, whenToUse: "Inside tabs only. Its next sibling ends the panel.",
  props: tab.props, content: { accepts: "markdown", min: 1 }, examples: [],
}, panel);
