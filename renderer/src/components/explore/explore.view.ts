import type { ComponentDefinition } from "../../contract/component.domain.ts";
import type { ControlSpec, Lang, StateSpec } from "../../catalog/contract.domain.ts";
import { field } from "../../catalog/definition.ts";
import { element } from "../../core/html.ts";
import { header } from "../../parts/units.ts";

interface Words { reset: string; controls: string; on: string; off: string }

function control(name: string, c: ControlSpec, lang: Lang, labels: Words) {
  const attrs = { "data-control": name, "data-chrome": "" };
  const value = c.kind === "toggle" ? c.start ? labels.on : labels.off :
    String(c.start) + (c.kind === "slider" && c.unit ? " " + c.unit : "");
  const input = c.kind === "choice" ? element("select", { ...attrs, disabled: true }, c.options.map(option =>
    element("option", { selected: c.start === option, value: option }, option))) :
    c.kind === "toggle" ? element("input", { ...attrs, type: "checkbox", checked: c.start, disabled: true }) :
    element("input", { ...attrs, type: "range", min: c.min, max: c.max, step: c.step ?? "any", value: c.start, "aria-valuetext": value, disabled: true });
  return element("label", { lang }, element("span", {}, c.label), element("span", { "data-current": "", "aria-hidden": "true" }, value), input);
}

export const view: ComponentDefinition["view"] = ({ root, props, labels, data, slot }) => {
  // SAFETY: prepare returns the names in this validated state in source order.
  const state = field(props, "state") as unknown as StateSpec;
  const { names, lang } = data as { names: readonly string[]; lang: Lang };
  const words = labels as unknown as Words;
  return element("section", { ...root, "data-explore": lang, "data-props": JSON.stringify(state) },
    header(String(field(props, "title"))), slot("body"),
    names.length ? element("div", { "data-controls": "", role: "group", "aria-label": words.controls },
      names.map(name => control(name, state.controls![name]!, lang, words)),
      element("button", { type: "button", "data-reset": "", "data-chrome": "", hidden: true }, words.reset)) : [], slot("tail"));
};
