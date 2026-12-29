import type { ComponentDefinition } from "../../contract/component.domain.ts";
import { field } from "../../catalog/definition.ts";
import { guideItem } from "../../parts/guide.view.ts";
import { noteTitle } from "./title.ts";

export const note: ComponentDefinition["view"] = ({ root, props, labels, slot }) => {
  const lines = field(props, "lines");
  return guideItem(root, noteTitle(lines, labels), slot("body"), lines);
};
