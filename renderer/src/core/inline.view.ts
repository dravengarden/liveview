import { element } from "./html.ts";
import type { Image, Inline } from "./model.domain.ts";
import type { Child, Element } from "./tree.domain.ts";

/** A run of text and the units inside it. */
export const inlineView = (content: readonly Inline[]): readonly Child[] => content.map(unitView);

function unitView(inline: Inline): Child {
  switch (inline.kind) {
    case "text":
      return inline.text;
    case "code":
      return element("code", {}, inline.text);
    case "break":
      // The newline makes the page's text agree with the canonical text.
      return [element("br", {}), "\n"];
    case "strong":
      return element("strong", {}, inlineView(inline.children));
    case "emphasis":
      return element("em", {}, inlineView(inline.children));
    case "strike":
      return element("del", {}, inlineView(inline.children));
    case "element":
      return element(inline.tag, { title: inline.title }, inlineView(inline.children));
    case "image":
      return imageView(inline);
    case "link":
      return element("a", { href: inline.href, title: inline.title }, inlineView(inline.children));
  }
}

export const imageView = ({ src, alt, title, width, height }: Image): Element =>
  element("img", { src, alt, title, width, height, loading: "lazy", decoding: "async" });
