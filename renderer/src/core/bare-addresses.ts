// GitHub's bare addresses, such as www.example.com. The packages look for them at
// every letter and then again in the whole tree; most documents have few or none.

import type { Nodes, Root } from "mdast";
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
