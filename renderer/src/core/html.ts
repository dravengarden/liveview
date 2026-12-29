// Builds the page as a tree, and writes a tree as HTML.

import type { Attributes, Child, Element, Node, Text } from "./tree.domain.ts";

export const element = (tagName: string, properties: Attributes, ...children: readonly Child[]): Element => {
  const nodes: Node[] = [];
  add(nodes, children);
  return { type: "element", tagName, properties, children: nodes };
};

export const text = (value: string): Text => ({ type: "text", value });

function add(nodes: Node[], children: readonly Child[]): void {
  for (const child of children) {
    if (typeof child === "string") nodes.push(text(child));
    else if ("type" in child) nodes.push(child);
    else add(nodes, child);
  }
}

/** Elements without content, and so without an end tag. */
const VOID = new Set(["br", "hr", "img", "input"]);

/** Every text and value is escaped here, so no view has to think of it. */
export function toHtml({ children }: { readonly children: readonly Node[] }, compact = false): string {
  let html = "";
  for (const node of children) {
    if (node.type === "text") {
      html += escape(node.value);
      continue;
    }
    html += `<${node.tagName}`;
    for (const name in node.properties) {
      const value = node.properties[name];
      if (value === undefined || value === false) continue;
      // Unquoted values are safe only for a narrow alphabet. Restrict this
      // to data attributes so that SVG and browser controls stay unchanged.
      const raw = value === true ? "" : String(value);
      html += " " + name;
      if (compact && name.startsWith("data-") && /^[\w.:@-]*$/.test(raw)) {
        if (raw) html += "=" + raw;
      } else html += `="${escape(raw)}"`;
    }
    html += VOID.has(node.tagName) ? ">" : `>${toHtml(node, compact)}</${node.tagName}>`;
  }
  return html;
}

const SPECIAL = /[&<>"]/;

const escape = (value: string): string =>
  SPECIAL.test(value)
    ? value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
    : value;
