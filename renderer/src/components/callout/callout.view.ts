import type { ComponentDefinition } from "../../contract/component.domain.ts";
import { element } from "../../core/html.ts";
import { header, icon } from "../../parts/units.ts";
import { titleOf, tone } from "./title.ts";

export const view: ComponentDefinition["view"] = ({ root, props, labels, slot }) => {
  const kind = tone(props);
  const title = titleOf(props, labels);
  const mark = kind === "warning" ? icon("M8 2.2 14.4 13.4H1.6Z M8 6.6v3.2M8 11.6v.1") : undefined;
  return element("aside", { ...root, "data-tone": kind, "aria-label": title }, header(title, mark), slot("body"));
};
