import type { ListingStyle } from "./code.ts";
import { element } from "./html.ts";
import type { Listing } from "./model.domain.ts";
import type { RootAttributes } from "./placement.domain.ts";
import type { Child, Element } from "./tree.domain.ts";

const names = ["", "comment", "keyword", "string", "constant", "entity", "variable"];

// Difference array: even many overlapping ranges take linear time.
function marks(meta: string, length: number): Int32Array {
  const changes = new Int32Array(length + 1);
  const list = /\{([\d, -]+)\}/.exec(meta)?.[1] ?? "";
  for (const part of list.split(",")) {
    const [from, to = from] = part.split("-").map(Number);
    if (from && to && from <= to && from <= length) {
      changes[from - 1]!++;
      changes[Math.min(to, length)]!--;
    }
  }
  return changes;
}

export function listingView(
  block: Listing, root: RootAttributes | undefined, { ink, label }: ListingStyle,
  labels: Readonly<Record<"copy" | "copied" | "failed" | "code", string>>,
): Element {
  const title = /(?:^|\s)title=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(block.meta);
  const caption = title?.[1] ?? title?.[2] ?? title?.[3] ?? "";
  const lines = block.text.split("\n");
  const meta = block.meta.replace(title?.[0] ?? "", "");
  const changes = marks(meta, lines.length);
  const unnumbered = lines.length < 5 && !changes.some(n => n > 0) && !/(?:^|\s)line-numbers(?:\s|$)/.test(meta);
  let active = 0;
  let offset = 0;
  const content: Child[] = [];
  for (const [i, line] of lines.entries()) {
    active += changes[i]!;
    const tokens: Child[] = [];
    for (let start = 0; start < line.length;) {
      const colour = ink?.[offset + start] ?? 0;
      let end = start + 1;
      while (end < line.length && (ink?.[offset + end] ?? 0) === colour) end++;
      const value = line.slice(start, end);
      tokens.push(colour ? element("span", { "data-token": names[colour] }, value) : value);
      start = end;
    }
    if (i) content.push("\n");
    content.push(element("span", {
      "data-target": `line:${i + 1}`, "data-marked": active > 0,
    }, element("span", { "aria-hidden": "true", "data-chrome": "", "data-number": i + 1 }), tokens));
    offset += line.length + 1;
  }
  return element("figure", { "data-code": block.language, "data-unnumbered": unnumbered },
    element("figcaption", { "data-chrome": "" },
      element("span", {}, caption || label || labels.code),
      caption && label ? element("span", {}, label) : [],
      element("button", {
        type: "button", "data-chrome": "", "data-copy-code": "",
        "data-copied": labels.copied, "data-failed": labels.failed, "aria-live": "polite", hidden: true,
      }, labels.copy)),
    element("pre", { ...root, "data-scroll": "", tabindex: 0, "aria-label": caption || label || labels.code },
      element("code", {}, content)));
}
