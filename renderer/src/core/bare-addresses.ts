// GitHub's bare addresses, such as www.example.com. The packages look for them at
// every letter and then again in the whole tree; most documents have few or none.

import type { Link, Nodes, Paragraph, PhrasingContent, Root } from "mdast";
import type { Extension as TreeExtension } from "mdast-util-from-markdown";
import { gfmAutolinkLiteralFromMarkdown } from "mdast-util-gfm-autolink-literal";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";

/** Every bare address has one of these. */
const SIGN = /www\.|https?:\/\/|@/i;

/** What the tokenizer needs for this source. */
export const addressSyntax = (source: string): readonly ReturnType<typeof gfmAutolinkLiteral>[] =>
  SIGN.test(source) ? [gfmAutolinkLiteral()] : [];

const { transforms, ...rest } = gfmAutolinkLiteralFromMarkdown();

/** Turns what the tokenizer found into links. */
export const addressTree: TreeExtension = rest;

/** The package's own search for the rest, only in the parts where it can find something. */
export function linkAddresses(tree: Nodes): void {
  if (!("children" in tree) || tree.type === "link" || tree.type === "linkReference") return;
  if (tree.children.some((child) => child.type === "text" && SIGN.test(child.value))) {
    // SAFETY: the search walks whatever tree it gets; only its type asks for a whole one.
    for (const transform of transforms ?? []) transform(tree as Nodes as Root);
  } else tree.children.forEach(linkAddresses);
}

/** GFM can take the closing punctuation, the next sentence and even the next
 * address as part of one URL. Split them once before retrying its link search. */
const BOUNDARY = /([（）。，；：！？、「」『』【】《》])/u;

export function splitAddress(node: Link): readonly PhrasingContent[] | null {
  const label = node.children[0];
  if (label?.type !== "text" || node.children.length !== 1 || !/^https?:\/\//i.test(node.url)) return null;
  const at = label.value.search(BOUNDARY);
  if (at < 1) return null;
  const suffix = label.value.slice(at);
  const rest: Paragraph = {
    type: "paragraph",
    children: suffix.split(BOUNDARY).map(value => ({ type: "text", value })),
  };
  linkAddresses(rest);
  return [
    { ...node, url: node.url.slice(0, -suffix.length), children: [{ type: "text", value: label.value.slice(0, at) }] },
    ...rest.children,
  ];
}
