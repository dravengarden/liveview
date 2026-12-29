// Markdown to the typed document: CommonMark with GitHub's strikethrough, task
// items and bare addresses. Emphasis also works beside Chinese punctuation, and
// one `~` is only a character.

import type { Definition, List, Nodes, Parents, PhrasingContent, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmAutolinkLiteralFromMarkdown } from "mdast-util-gfm-autolink-literal";
import { gfmStrikethroughFromMarkdown } from "mdast-util-gfm-strikethrough";
import { gfmTaskListItemFromMarkdown } from "mdast-util-gfm-task-list-item";
import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";
import { gfmStrikethroughCjkFriendly } from "micromark-extension-cjk-friendly-gfm-strikethrough";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";
import { gfmTaskListItem } from "micromark-extension-gfm-task-list-item";
import { normalizeUri } from "micromark-util-sanitize-uri";
import { isSafeAddress } from "./address.domain.ts";
import type { Block, Inline, ListItem } from "./model.domain.ts";
import type { Problem } from "./problem.domain.ts";
import { settleText } from "./settle-text.domain.ts";

export interface ParsedDocument {
  readonly blocks: readonly Block[];
  readonly problems: readonly Problem[];
}

export function parseMarkdown(source: string): ParsedDocument {
  const tree = fromMarkdown(source, {
    extensions: [
      gfmAutolinkLiteral(),
      gfmTaskListItem(),
      gfmStrikethroughCjkFriendly({ singleTilde: false }),
      cjkFriendlyExtension(),
    ],
    mdastExtensions: [
      gfmAutolinkLiteralFromMarkdown(),
      gfmTaskListItemFromMarkdown(),
      gfmStrikethroughFromMarkdown(),
    ],
  });
  const problems: Problem[] = [];
  const definitions = definitionsIn(tree);

  const typed = (node: Nodes): string =>
    source.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0);

  /** What the document cannot hold is shown as typed, so that nothing is lost. */
  const unsupported = (node: Nodes, what: string): Inline => {
    problems.push({
      level: "error",
      code: "unsupported",
      message: `${what} is not supported.`,
      line: lineOf(node),
    });
    return { kind: "code", text: typed(node) };
  };

  const link = (
    node: Nodes & { readonly children: readonly PhrasingContent[] },
    { url, title }: Pick<Definition, "url" | "title">,
  ): readonly Inline[] => {
    const children = inlines(node.children);
    if (!isSafeAddress(url)) {
      problems.push({
        level: "error",
        code: "unsafe-link",
        message: `A link may not go to \`${url}\`.`,
        line: lineOf(node),
        hint: "Use http, https, mailto, tel or a relative address.",
      });
      return children;
    }
    return [{
      kind: "link",
      href: normalizeUri(url),
      ...(title ? { title } : {}),
      bare: !typed(node).startsWith("["),
      children,
    }];
  };

  const inlines = (nodes: readonly PhrasingContent[]): readonly Inline[] => nodes.flatMap(inline);

  const inline = (node: PhrasingContent): readonly Inline[] => {
    switch (node.type) {
      case "text":
        return [{ kind: "text", text: node.value }];
      case "inlineCode":
        return [{ kind: "code", text: node.value }];
      case "break":
        return [{ kind: "break" }];
      case "strong":
      case "emphasis":
        return [{ kind: node.type, children: inlines(node.children) }];
      case "delete":
        return [{ kind: "strike", children: inlines(node.children) }];
      case "link":
        return link(node, node);
      case "linkReference": {
        const definition = definitions.get(node.identifier);
        return definition ? link(node, definition) : [{ kind: "text", text: typed(node) }];
      }
      case "image":
      case "imageReference":
        return [unsupported(node, "An image")];
      case "html":
        return [unsupported(node, "Raw HTML")];
      case "footnoteReference":
        return [unsupported(node, "A footnote")];
    }
  };

  const text = (nodes: readonly PhrasingContent[]): readonly Inline[] => settleText(inlines(nodes));

  const list = (node: List): Block => {
    const loose = node.spread === true || node.children.some((item) => item.spread === true);
    return {
      kind: "list",
      line: lineOf(node),
      start: node.ordered === true ? node.start ?? 1 : null,
      items: node.children.map((item): ListItem => {
        const [first, ...rest] = item.children;
        const own = !loose && first?.type === "paragraph";
        return {
          line: lineOf(item),
          task: typeof item.checked === "boolean" ? item.checked ? "done" : "open" : null,
          content: own ? text(first.children) : [],
          blocks: (own ? rest : item.children).flatMap(block),
        };
      }),
    };
  };

  const block = (node: RootContent): readonly Block[] => {
    const line = lineOf(node);
    switch (node.type) {
      case "paragraph":
        return [{ kind: "paragraph", line, content: text(node.children) }];
      case "heading":
        return [{ kind: "heading", line, depth: node.depth, content: text(node.children) }];
      case "blockquote":
        return [{ kind: "quote", line, blocks: node.children.flatMap(block) }];
      case "list":
        return [list(node)];
      case "thematicBreak":
        return [{ kind: "rule", line }];
      case "definition":
        return [];
      case "code":
        return [{ kind: "paragraph", line, content: [unsupported(node, "A code block")] }];
      case "html":
        return [{ kind: "paragraph", line, content: [unsupported(node, "Raw HTML")] }];
      default:
        return [{ kind: "paragraph", line, content: [unsupported(node, `\`${node.type}\``)] }];
    }
  };

  return { blocks: tree.children.flatMap(block), problems };
}

const lineOf = (node: Nodes): number => node.position?.start.line ?? 1;

/** Link definitions by identifier. The first of several wins, as in CommonMark. */
function definitionsIn(tree: Parents): ReadonlyMap<string, Definition> {
  const found = new Map<string, Definition>();
  const visit = (node: Nodes): void => {
    if (node.type === "definition" && !found.has(node.identifier)) found.set(node.identifier, node);
    if ("children" in node) node.children.forEach(visit);
  };
  visit(tree);
  return found;
}
