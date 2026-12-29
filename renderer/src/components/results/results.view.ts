import { field } from "../../catalog/definition.ts";
import type { ComponentDefinition } from "../../contract/component.domain.ts";
import { element } from "../../core/html.ts";

export const view: ComponentDefinition["view"] = ({ root, props, labels, data }) => {
  // SAFETY: prepare returns one pair per item.
  const values = data as readonly { label: string; text: string }[];
  return element("div", { ...root, "data-results": "", "data-follows": "", "data-empty": String(labels),
    "data-props": JSON.stringify(field(props, "items")) },
    element("dl", {}, values.map(item => element("div", {}, element("dt", {}, item.label), element("dd", {}, item.text)))),
    element("span", { "data-chrome": "", "aria-live": "polite", "aria-atomic": "true" }));
};
