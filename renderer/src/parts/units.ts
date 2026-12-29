import type { Element, Node, RootAttributes } from "../contract/component.domain.ts";
import { element } from "../core/html.ts";

export function icon(path: string): Element {
  return element("svg", { "data-icon": "", viewBox: "0 0 16 16", width: 16, height: 16,
    "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": 1.6,
    "stroke-linecap": "round", "stroke-linejoin": "round" }, element("path", { d: path }));
}

export function header(title: string, mark?: Node): Element {
  return element("p", { "data-header": "" }, mark ?? [], title);
}

export function disclosure(root: RootAttributes, title: string, body: Node, open = false): Element {
  return element("details", { ...root, "data-disclosure": "", open },
    element("summary", {}, icon("M6 3l5 5-5 5"), title), body);
}
