import type { ComponentDefinition, Json, Node, RootAttributes } from "../contract/component.domain.ts";
import { field } from "../catalog/definition.ts";
import { element } from "../core/html.ts";
import { header } from "./units.ts";

export function guideItem(root: RootAttributes, title: string, body: Node, focus: Json | undefined) {
  return element("li", { ...root, "data-step": "", "data-focus": typeof focus === "string" ? focus : undefined },
    header(title), body);
}

export const guide: ComponentDefinition["view"] = ({ root, props, slot }) => {
  const title = field(props, "title");
  return element("section", { ...root, "data-guide": "" }, typeof title === "string" ? header(title) : [],
    slot("body"), slot("items"));
};
