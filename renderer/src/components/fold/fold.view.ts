import type { ComponentDefinition } from "../../contract/component.domain.ts";
import { field } from "../../catalog/definition.ts";
import { disclosure } from "../../parts/units.ts";

export const view: ComponentDefinition["view"] = ({ root, props, slot }) =>
  disclosure(root, String(field(props, "title")), slot("body"), field(props, "open") === true);
