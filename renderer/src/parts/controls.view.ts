import type { ControlSpec, Lang, StateSpec } from "../catalog/contract.domain.ts";
import { element } from "../core/html.ts";

export interface Words { reset: string; controls: string; on: string; off: string }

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

export function controls(specs: StateSpec["controls"], lang: Lang, words: Words) {
  const fields = Object.entries(specs ?? {});
  return fields.length ? element("div", { "data-controls": "", role: "group", "aria-label": words.controls },
    fields.map(([name, spec]) => control(name, spec, lang, words)),
    element("button", { type: "button", "data-reset": "", "data-chrome": "", hidden: true }, words.reset)) : [];
}
