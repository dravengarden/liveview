import type { Problem } from "../contract/component.domain.ts";
import { componentError, type ComponentResult } from "./components.ts";
import { element } from "./html.ts";
import type { Block, ComponentBlock } from "./model.domain.ts";
import type { RootAttributes } from "./placement.domain.ts";
import type { Attributes, Child, Element, Node } from "./tree.domain.ts";

/** Slots are opaque islands. A nested component cannot satisfy a parent's missing target. */
function check(view: Element, root: Attributes, slots: readonly Element[], result: ComponentResult): void {
  for (const [name, value] of Object.entries(root)) {
    if (view.properties[name] !== value) throw new Error("missing root attributes");
  }
  const targets = new Set(result.description.targets.map(target => target.key));
  const seen = new Set<Element>();
  const expected = new Set(slots);
  let next = 0;
  const visit = (node: Node, depth: number): void => {
    if (node.type === "text" && typeof node.value === "string") return;
    if (node.type !== "element" || depth > 100 || seen.has(node)) throw new Error("invalid view tree");
    seen.add(node);
    if (expected.has(node)) {
      if (slots[next++] !== node) throw new Error("incorrect slot order");
      return;
    }
    const key = node.properties["data-target"];
    if (typeof key === "string") targets.delete(key);
    for (const child of node.children) visit(child, depth + 1);
  };
  visit(view, 0);
  if (next !== slots.length) throw new Error("missing slot");
  if (targets.size) throw new Error("missing target");
}

export function componentView(
  block: ComponentBlock, result: ComponentResult, attributes: RootAttributes,
  inner: (blocks: readonly Block[]) => Child, problems: Problem[],
): Element {
  const { name, version, line, props } = block;
  const { definition, labels, data, description } = result;
  // Draw each child once. A failed parent reuses the very same children.
  const slots = new Map(Object.entries(block.slots).map(([key, blocks]) =>
    [key, element(definition?.slotTags?.[key] ?? "div", { "data-slot": key }, inner(blocks))]));
  const children = [...slots.values()];
  if (definition) {
    const root = { ...attributes, ...(definition.live ? { "data-component": `${name}@${version}` } : {}) };
    try {
      const view = definition.view({
        root: { ...root }, props, data, labels: labels ?? null,
        slot(key) {
          const child = slots.get(key);
          if (!child) throw new Error("unknown slot");
          return child;
        },
      });
      check(view, root, children, result);
      return view;
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : "view failed";
      problems.push(componentError(line, `Cannot show ${name}@${version}: ${reason}`));
    }
  }
  return element("div", { ...attributes, "data-fallback": "" },
    element("pre", { "data-scroll": "", tabindex: 0 }, description.text),
    block.fallbackSource && block.fallbackSource !== description.text
      ? element("pre", { "data-chrome": "", "data-scroll": "", tabindex: 0 }, block.fallbackSource)
      : [],
    children);
}
