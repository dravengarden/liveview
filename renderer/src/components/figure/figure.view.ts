import type { ComponentDefinition } from "../../contract/component.domain.ts";
import { field } from "../../catalog/definition.ts";
import { element } from "../../core/html.ts";

export const view: ComponentDefinition["view"] = ({ root, labels, slot }) =>
  element("figure", { ...root, "data-figure": "", "data-open": String(field(labels, "enlarge")),
    "data-close": String(field(labels, "close")) }, slot("body"), slot("caption"));
