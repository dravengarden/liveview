import type { ComponentDefinition } from "../../contract/component.domain.ts";
import { controls, type Words } from "../../parts/controls.view.ts";
import type { Lang, StateSpec } from "../../catalog/contract.domain.ts";
import { field } from "../../catalog/definition.ts";
import { element } from "../../core/html.ts";
import { header } from "../../parts/units.ts";

export const view: ComponentDefinition["view"] = ({ root, props, labels, data, slot }) => {
  // SAFETY: the catalog checked the state and selected this language.
  const state = field(props, "state") as unknown as StateSpec;
  const { lang } = data as { lang: Lang };
  const words = labels as unknown as Words;
  return element("section", { ...root, "data-explore": lang, "data-props": JSON.stringify(state) },
    header(String(field(props, "title"))), slot("body"),
    field(props, "docked") ? [] : controls(state?.controls, lang, words), slot("tail"));
};
