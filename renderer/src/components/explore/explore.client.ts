/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import type { ControlStore } from "../../client/store.ts";
import type { ControlSpec, StateSpec } from "../../catalog/contract.domain.ts";
import { openScope, startOf, read, reduce } from "../../catalog/scope.domain.ts";
import { language, shown, words } from "./explore.domain.ts";

function valid(control: ControlSpec, value: unknown): value is number | boolean | string {
  if (control.kind === "toggle") return typeof value === "boolean";
  if (control.kind === "choice") return typeof value === "string" && control.options.includes(value);
  return typeof value === "number" && value >= control.min && value <= control.max &&
    (!control.step || Math.abs((value - control.min) / control.step - Math.round((value - control.min) / control.step)) < 1e-7);
}

export function enhance(root: HTMLElement, _page: ParentNode, store?: ControlStore): () => void {
  const view = root.ownerDocument.defaultView!;
  const lang = language(root.dataset["explore"]!);
  const block = root.dataset["block"]!;
  const scope = openScope(JSON.parse(root.dataset["props"]!) as StateSpec);
  const initial = startOf(scope);
  let state = initial;
  const own = <T extends HTMLElement>(selector: string) => [...root.querySelectorAll<T>(selector)]
    .filter(node => node.closest("[data-explore]") === root);
  const fields = own<HTMLInputElement | HTMLSelectElement>("[data-control]");
  const texts = own("[data-value]");
  const followers = own("[data-follows]");
  const reset = own<HTMLButtonElement>("[data-reset]")[0];
  const events = new view.AbortController();
  const options = { signal: events.signal };
  let frame = 0;
  function paint(current = state) {
    frame = 0;
    const now = read(scope, current);
    root.toggleAttribute("data-changed", now.dirty);
    if (reset) reset.disabled = !now.dirty;
    fields.forEach((field, i) => {
      const { spec, value } = now.controls[i]!;
      const label = shown(spec, value, lang);
      if (spec.kind === "toggle" && "checked" in field) field.checked = value === true;
      else if (field.value !== String(value)) field.value = String(value);
      if (spec.kind === "slider") field.setAttribute("aria-valuetext", label);
      const currentLabel = field.previousElementSibling!;
      if (currentLabel.textContent !== label) currentLabel.textContent = label;
    });
    for (const node of texts) {
      const text = now.text(node.dataset["value"]!);
      node.textContent = text === "—" ? words[lang].unavailable : text;
    }
    for (const node of followers) node.dispatchEvent(new view.CustomEvent("reading", { detail: now }));
  }
  const change = () => {
    if (!frame) frame = view.requestAnimationFrame(() => paint());
    if (store) {
      const values: Record<string, number | boolean | string> = {};
      for (const [name, control] of Object.entries(scope.controls)) {
        const value = state.base[name];
        if (valid(control, value)) values[name] = value;
      }
      store.save(block, values);
    }
  };
  const saved = store?.load(block);
  for (const field of fields) {
    const name = field.dataset["control"]!;
    const control = scope.controls[name]!;
    if (saved && valid(control, saved[name])) state = reduce(scope, state, { type: "set", name, value: saved[name] });
    field.disabled = false;
    field.addEventListener("input", () => {
      const value = control.kind === "toggle" && "checked" in field ? field.checked :
        control.kind === "slider" ? Number(field.value) : field.value;
      if (!valid(control, value)) return;
      state = reduce(scope, state, { type: "set", name, value });
      change();
    }, options);
  }
  if (reset) {
    reset.hidden = false;
    reset.disabled = true;
    reset.addEventListener("click", () => { state = initial; change(); }, options);
  }
  // Child behaviours are installed by the end of this turn.
  frame = view.requestAnimationFrame(() => paint());
  view.addEventListener("beforeprint", () => { view.cancelAnimationFrame(frame); paint(initial); }, options);
  view.addEventListener("afterprint", () => paint(), options);
  return () => {
    events.abort();
    view.cancelAnimationFrame(frame);
    paint(initial);
    for (const field of fields) field.disabled = true;
    if (reset) { reset.hidden = true; reset.disabled = false; }
  };
}
