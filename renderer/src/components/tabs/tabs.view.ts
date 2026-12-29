import type { ComponentDefinition } from "../../contract/component.domain.ts";
import { element } from "../../core/html.ts";
import { field } from "../../catalog/definition.ts";
import { header } from "../../parts/units.ts";

export const panel: ComponentDefinition["view"] = ({ root, props, slot }) =>
  element("section", { ...root, "data-panel": "" }, header(String(field(props, "title"))), slot("body"));

export const view: ComponentDefinition["view"] = ({ root, labels, slot }) =>
  element("div", { ...root, "data-tabs": String(labels) }, slot("items"));
