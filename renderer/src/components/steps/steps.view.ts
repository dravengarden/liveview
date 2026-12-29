import type { ComponentDefinition } from "../../contract/component.domain.ts";
import { field } from "../../catalog/definition.ts";
import { element } from "../../core/html.ts";
import { guideItem } from "../../parts/guide.view.ts";

export const view: ComponentDefinition["view"] = ({ root, slot }) =>
  element("div", { ...root, "data-steps": "" }, slot("items"));

export const item: ComponentDefinition["view"] = ({ root, slot, props }) =>
  guideItem(root, String(field(props, "title")), slot("body"), field(props, "on"));
