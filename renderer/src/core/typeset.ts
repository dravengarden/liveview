import katex from "katex";
import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";
import { element, text } from "./html.ts";
import type { Equation } from "./model.domain.ts";
import type { Report } from "./problem.domain.ts";
import type { Element, Node } from "./tree.domain.ts";

/** Only KaTeX output, never the author's HTML. Preserve MathML and SVG. */
function convert(node: DefaultTreeAdapterTypes.ChildNode): Node {
  if ("value" in node) return text(node.value);
  if (!("tagName" in node)) throw new Error("Unexpected KaTeX output");
  const properties: Record<string, string> = {};
  for (const { name, prefix, value } of node.attrs) properties[prefix ? prefix + ":" + name : name] = value;
  return { type: "element", tagName: node.tagName, properties, children: node.childNodes.map(convert) };
}

export function typeset(equations: readonly Equation[], report: Report): ReadonlyMap<Equation, Element> {
  const views = new Map<Equation, Element>();
  for (const equation of equations) {
    const { tex, display, source } = equation;
    let markup: string;
    try {
      markup = katex.renderToString(tex, {
        displayMode: display, trust: false, strict: "ignore", maxSize: 100, maxExpand: 1000,
      });
    } catch (error) {
      if (!(error instanceof katex.ParseError || error instanceof RangeError)) throw error;
      const reason = error instanceof katex.ParseError ? error.rawMessage : "Too deeply nested";
      report("invalid-formula", equation, `KaTeX could not read this formula. ${reason}`, "Check the TeX or escape a literal dollar sign.");
      views.set(equation, element("code", { "data-formula": "" }, source));
      continue;
    }
    views.set(equation, element("span", { "data-formula": "" }, parseFragment(markup).childNodes.map(convert)));
  }
  return views;
}
