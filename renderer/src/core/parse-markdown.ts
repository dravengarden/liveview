// Markdown to the typed document: CommonMark with GitHub's tables, strikethrough,
// task items and bare addresses. Emphasis also works beside Chinese punctuation, and
// one `~` is only a character.

import type { Definition, List, Nodes, Parents, PhrasingContent, RootContent, Table } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmAutolinkLiteralFromMarkdown } from "mdast-util-gfm-autolink-literal";
import { gfmStrikethroughFromMarkdown } from "mdast-util-gfm-strikethrough";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTaskListItemFromMarkdown } from "mdast-util-gfm-task-list-item";
import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";
import { gfmStrikethroughCjkFriendly } from "micromark-extension-cjk-friendly-gfm-strikethrough";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTaskListItem } from "micromark-extension-gfm-task-list-item";
import { findFormula } from "./formula-syntax.domain.ts";
import { splitFrontMatter } from "./front-matter.domain.ts";
import type { Block, Inline, ListItem, TableCell } from "./model.domain.ts";
import { createHtmlReader, type Piece, paragraph } from "./parse-html.ts";
import { createProblems, type Place, type Problem } from "./problem.domain.ts";
import { settleText } from "./settle-text.domain.ts";
import { createUnits, type Files, type Resource } from "./units.ts";

export interface ParsedDocument {
  readonly blocks: readonly Block[];
  readonly problems: readonly Problem[];
  readonly resources: readonly Resource[];
  readonly frontMatter: string | null;
}

export function parseMarkdown(text: string, files?: Files): ParsedDocument {
  const { text: frontMatter, body: source } = splitFrontMatter(
    text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"),
  );
  const tree = fromMarkdown(source, {
    extensions: [
      gfmAutolinkLiteral(),
      gfmTable(),
      gfmTaskListItem(),
      gfmStrikethroughCjkFriendly({ singleTilde: false }),
      cjkFriendlyExtension(),
    ],
    mdastExtensions: [
      gfmAutolinkLiteralFromMarkdown(),
      gfmTableFromMarkdown(),
      gfmTaskListItemFromMarkdown(),
      gfmStrikethroughFromMarkdown(),
    ],
  });
  const lines = source.split("\n");
  const { report, all } = createProblems();
  const units = createUnits(files, report);
  const html = createHtmlReader(units, report);
  const definitions = definitionsIn(tree);

  const typed = (node: Nodes): string => source.slice(startOf(node), endOf(node));

  /** What the document cannot hold is shown as typed, so that nothing is lost. */
  const unsupported = (node: Nodes, what: string): Inline => {
    report("unsupported", placeOf(node), `${what} is not supported.`);
    return { kind: "code", text: typed(node) };
  };

  const link = (
    node: Nodes & { readonly children: readonly PhrasingContent[] },
    { url, title }: Pick<Definition, "url" | "title">,
  ): readonly Inline[] =>
    units.link({ url, title, bare: !typed(node).startsWith("[") }, inlines(node.children), placeOf(node));

  const image = (node: Nodes, alt: string | null | undefined, { url, title }: Pick<Definition, "url" | "title">): Inline =>
    units.image({ url, title, alt: alt?.trim() || null }, typed(node), placeOf(node));

  const htmlPiece = (node: Nodes, value: string): Piece => {
    const { line, column } = placeOf(node);
    return {
      kind: "html",
      html: value,
      placeOf: (offset) => {
        const before = value.slice(0, offset).split("\n");
        const down = before.length - 1;
        const across = before.at(-1)?.length ?? 0;
        if (down === 0) return { line, column: column + across };
        // Markdown takes the marks of a list or quote off the start of a line.
        const taken = (lines[line - 1 + down]?.length ?? 0) - (value.split("\n")[down]?.length ?? 0);
        return { line: line + down, column: Math.max(0, taken) + across + 1 };
      },
    };
  };

  const inlines = (nodes: readonly PhrasingContent[]): readonly Inline[] =>
    nodes.some(({ type }) => type === "html")
      ? html.content(nodes.map((node) =>
        node.type === "html" ? htmlPiece(node, node.value) : { kind: "content", read: () => inline(node) }
      ))
      : nodes.flatMap(inline);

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
        return [image(node, node.alt, node)];
      case "imageReference": {
        const definition = definitions.get(node.identifier);
        return [definition ? image(node, node.alt, definition) : { kind: "text", text: typed(node) }];
      }
      case "html":
        return inlines([node]);
      case "footnoteReference":
        return [unsupported(node, "A footnote")];
    }
  };

  /** All text of a block, where formulas are looked for as well. */
  const textOf = (node: Nodes & { readonly children: readonly PhrasingContent[] }): readonly Inline[] => {
    const formula = findFormula(withoutUnits(node));
    if (formula !== null) {
      const before = source.slice(0, startOf(node) + formula).split("\n");
      const place = { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 };
      report("unsupported", place, "A formula is not supported, so it is shown as typed.", "Write `\\$` for a dollar sign.");
    }
    return settleText(inlines(node.children));
  };

  /** The source of a block with code, HTML, addresses and the marks of emphasis crossed out. */
  const withoutUnits = (node: Nodes & { readonly children: readonly PhrasingContent[] }): string => {
    const from = startOf(node);
    let left = typed(node);
    const crossOut = (start: number, end: number, sign: string): void => {
      left = left.slice(0, start - from) + sign.repeat(end - start) + left.slice(end - from);
    };
    const visit = (child: PhrasingContent): void => {
      if (child.type === "text" || child.type === "break") return;
      const first = "children" in child ? child.children[0] : undefined;
      const last = "children" in child ? child.children.at(-1) : undefined;
      if (!("children" in child) || !first || !last) crossOut(startOf(child), endOf(child), "x");
      else {
        // No formula ends with this sign, so `**$5** or **$6**` holds none.
        crossOut(startOf(child), startOf(first), "~");
        crossOut(endOf(last), endOf(child), "~");
        child.children.forEach(visit);
      }
    };
    node.children.forEach(visit);
    return left;
  };

  const list = (node: List): Block => {
    const loose = node.spread === true || node.children.some((item) => item.spread === true);
    return {
      kind: "list",
      line: lineOf(node),
      start: node.ordered === true ? node.start ?? 1 : null,
      items: node.children.map((item): ListItem => {
        const [first, ...rest] = item.children;
        const own = !loose && first?.type === "paragraph" && !startsDrawing(first);
        return {
          line: lineOf(item),
          task: typeof item.checked === "boolean" ? item.checked ? "done" : "open" : null,
          content: own ? textOf(first) : [],
          blocks: blocks(own ? rest : item.children),
        };
      }),
    };
  };

  /** Rows are as long as the first one, as on GitHub. */
  const table = ({ align = [], children, ...node }: Table): Block => {
    const [head = [], ...rows] = children.map((row, index) =>
      Array.from(children[0]?.children ?? [], (_, column): TableCell => {
        const cell = row.children[column];
        return {
          header: index === 0,
          align: align?.[column] ?? null,
          columns: 1,
          rows: 1,
          content: cell ? textOf(cell) : [],
          blocks: [],
        };
      })
    );
    return { kind: "table", line: lineOf({ ...node, children }), head: [head], rows };
  };

  const block = (node: RootContent): readonly Block[] => {
    const line = lineOf(node);
    switch (node.type) {
      case "paragraph":
        return [paragraph(line, textOf(node))];
      case "heading":
        return [{ kind: "heading", line, depth: node.depth, content: textOf(node) }];
      case "blockquote":
        return [{ kind: "quote", line, blocks: blocks(node.children) }];
      case "list":
        return [list(node)];
      case "thematicBreak":
        return [{ kind: "rule", line }];
      case "table":
        return [table(node)];
      case "definition":
        return [];
      case "html":
        return blocks([node]);
      case "code":
        return [{ kind: "paragraph", line, content: [unsupported(node, "A code block")] }];
      default:
        return [{ kind: "paragraph", line, content: [unsupported(node, `\`${node.type}\``)] }];
    }
  };

  /** Raw HTML may hold the blocks after it, so all blocks beside it are read with it. */
  const blocks = (nodes: readonly RootContent[]): readonly Block[] => {
    if (!nodes.some((node) => node.type === "html" || startsDrawing(node))) return nodes.flatMap(block);
    const pieces: Piece[] = [];
    let after = 0;
    for (const [index, node] of nodes.entries()) {
      if (index < after) continue;
      if (node.type !== "html" && !startsDrawing(node)) {
        pieces.push({ kind: "blocks", read: () => block(node) });
        continue;
      }
      // For Markdown a drawing ends at its first blank line, so take it from the source.
      const isOpen = node.type !== "html" || count(node.value, /<svg[\s>]/gi) > count(node.value, /<\/svg/gi);
      const last = isOpen ? nodes.findIndex((other, at) => at >= index && /<\/svg\s*>/i.test(typed(other))) : -1;
      const end = nodes[last];
      after = end ? last + 1 : index + 1;
      pieces.push(htmlPiece(node, end ? source.slice(startOf(node), endOf(end)) : node.type === "html" ? node.value : typed(node)));
    }
    return html.blocks(pieces);
  };

  /** Whether a paragraph is a drawing: its first tag has more after it on the line. */
  const startsDrawing = (node: RootContent): boolean => {
    const first = node.type === "paragraph" ? node.children[0] : undefined;
    return first?.type === "html" && /^<svg[\s>]/i.test(first.value);
  };

  return { blocks: blocks(tree.children), problems: all(), resources: units.resources(), frontMatter };
}

const startOf = (node: Nodes): number => node.position?.start.offset ?? 0;
const endOf = (node: Nodes): number => node.position?.end.offset ?? 0;
const lineOf = (node: Nodes): number => placeOf(node).line;

const placeOf = ({ position }: Nodes): Place =>
  position ? { line: position.start.line, column: position.start.column } : { line: 1, column: 1 };

const count = (text: string, pattern: RegExp): number => [...text.matchAll(pattern)].length;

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
