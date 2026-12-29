import { element } from "./html.ts";
import type { Equation, Image, Inline } from "./model.domain.ts";
import type { Child, Element } from "./tree.domain.ts";

export type Formulas = ReadonlyMap<Equation, Element>;

/** A run of text and the units inside it. */
export const inlineView = (content: readonly Inline[], formulas: Formulas): readonly Child[] =>
  content.map((inline) => unitView(inline, formulas));

function unitView(inline: Inline, formulas: Formulas): Child {
  switch (inline.kind) {
    case "math":
      return formulas.get(inline)!;
    case "value":
      return element("span", { "data-value": inline.source }, inline.text);
    case "raw":
    case "text":
      return inline.text;
    case "code":
      return element("code", {}, inline.text);
    case "break":
      // The newline makes the page's text agree with the canonical text.
      return [element("br", {}), "\n"];
    case "strong":
      return element("strong", {}, inlineView(inline.children, formulas));
    case "emphasis":
      return element("em", {}, inlineView(inline.children, formulas));
    case "strike":
      return element("del", {}, inlineView(inline.children, formulas));
    case "element":
      return element(inline.tag, { title: inline.title }, inlineView(inline.children, formulas));
    case "image":
      return imageView(inline);
    case "link":
      if (inline.call) return element("sup", {}, element("a", {
        id: inline.call.id, role: "doc-noteref", href: inline.href, "aria-label": inline.title,
      }, inlineView(inline.children, formulas)));
      return element("a", { href: inline.href, title: inline.title }, inlineView(inline.children, formulas));
  }
}

export const imageView = ({ src, alt, title, width, height, missing }: Image): Element =>
  missing ? element("span", { "data-missing": "" }, alt) : element("img", { src, alt, title, width, height, loading: "lazy", decoding: "async" });
