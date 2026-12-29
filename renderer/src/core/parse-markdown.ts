// Markdown to the typed document: CommonMark with GitHub's tables, strikethrough,
// task items and bare addresses. Emphasis also works beside Chinese punctuation, and
// one `~` is only a character.

import type { Definition, List, Nodes, PhrasingContent, RootContent, Table } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmStrikethroughFromMarkdown } from "mdast-util-gfm-strikethrough";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTaskListItemFromMarkdown } from "mdast-util-gfm-task-list-item";
import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";
import { gfmStrikethroughCjkFriendly } from "micromark-extension-cjk-friendly-gfm-strikethrough";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTaskListItem } from "micromark-extension-gfm-task-list-item";
import { addressSyntax, addressTree, linkAddresses, splitAddress } from "./bare-addresses.ts";
import { canonicalText } from "./canonical-text.domain.ts";
import type { Catalog } from "./catalog.ts";
import { componentSyntax, componentTree, groupContainers } from "./component-syntax.ts";
import { formulaSyntax, formulaTree } from "./formula.ts";
import { notesIn, noteSyntax, noteTree } from "./footnotes.ts";
import { splitFrontMatter } from "./front-matter.domain.ts";
import { limits } from "./limits.ts";
import type { SourceBlock as Block, RawBlock, Equation, Inline, Listing, ListItem, TableCell } from "./model.domain.ts";
import { createHtmlReader, type Piece, paragraph } from "./parse-html.ts";
import { createProblems, type Place, type Problem, type Report } from "./problem.domain.ts";
import { settleText } from "./settle-text.domain.ts";
import { lastUpTo, lineStarts } from "./sorted.domain.ts";
import { createUnits, type Files, type Resource } from "./units.ts";

export interface ParsedDocument {
  readonly blocks: readonly Block[];
  readonly hasRawBlocks: boolean;
  readonly problems: () => readonly Problem[];
  readonly listings: readonly Listing[];
  readonly equations: readonly Equation[];
  readonly report: Report;
  readonly resources: readonly Resource[];
  readonly frontMatter: string | null;
}

export function parseMarkdown(
  text: string, files?: Files, syntax?: Pick<Catalog, "containers" | "fences" | "alerts" | "disclosure" | "strict">,
  namespace?: string, lang = "en",
): ParsedDocument {
  const containers = syntax?.containers ?? {};
  const { text: frontMatter, body: source } = splitFrontMatter(
    text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"),
  );
  const { report, all } = createProblems();
  const notes = source.includes("[^");
  const tree = fromMarkdown(source, {
    extensions: [
      ...(notes ? [noteSyntax(source)] : []),
      ...formulaSyntax(source),
      ...componentSyntax(source, containers, syntax?.strict),
      ...addressSyntax(source),
      gfmTable(),
      gfmTaskListItem(),
      gfmStrikethroughCjkFriendly({ singleTilde: false }),
      cjkFriendlyExtension(),
      limits(report),
    ],
    mdastExtensions: [
      ...(notes ? [noteTree] : []),
      formulaTree,
      componentTree,
      addressTree,
      gfmTableFromMarkdown(),
      gfmTaskListItemFromMarkdown(),
      gfmStrikethroughFromMarkdown(),
    ],
  });
  const lines = source.split("\n");
  const units = createUnits(files, report);
  const html = createHtmlReader(units, report);
  // All that follows walks the tree by recursion, so nothing in it may be too deep.
  const tooDeep = new Set<RootContent>(tree.children.filter(isTooDeep));
  const shallow = tree.children.filter((node) => !tooDeep.has(node));
  shallow.forEach(linkAddresses);
  const definitions = definitionsIn(shallow);
  const endnotes = notes ? notesIn(shallow, source, namespace, report, lang) : undefined;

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
    const starts = lineStarts(value);
    return {
      kind: "html",
      html: value,
      placeOf: (offset) => {
        const down = lastUpTo(starts, offset);
        const start = starts[down] ?? 0;
        const across = offset - start;
        if (down === 0) return { line, column: column + across };
        // Markdown takes the marks of a list or quote off the start of a line.
        const taken = (lines[line - 1 + down]?.length ?? 0) - ((starts[down + 1] ?? value.length + 1) - 1 - start);
        return { line: line + down, column: Math.max(0, taken) + across + 1 };
      },
    };
  };

  const inlines = (nodes: readonly PhrasingContent[]): readonly Inline[] =>
    nodes.some(({ type }) => type === "html")
      ? html.content(nodes.map((node) =>
        node.type === "html" ? htmlPiece(node, node.value) : {
          kind: "content",
          ...(node.type === "formula" ? { literal: node.value } : {}),
          read: () => inline(node),
        }
      ))
      : nodes.flatMap(inline);

  let hasRawBlocks = false;
  const listings: Listing[] = [];
  const equations: Equation[] = [];
  const equation = (node: Extract<Nodes, { type: "formula" | "display" }>): Equation => {
    const source = node.value;
    const display = source.startsWith("$$");
    const raw = display ? source.slice(2, -2).trim() : source.slice(1, -1);
    const tex = node.type === "formula" && node.inCell ? raw.replaceAll("\\|", "|") : raw;
    const value: Equation = { kind: "math", tex, display, source, ...placeOf(node) };
    equations.push(value);
    return value;
  };

  const inline = (node: PhrasingContent): readonly Inline[] => {
    switch (node.type) {
      case "text":
        return [{ kind: "text", text: node.value }];
      case "formula":
        return [equation(node)];
      case "rawValue":
        return [{ kind: "raw", line: lineOf(node), text: node.value }];
      case "inlineCode":
        return [{ kind: "code", text: node.value }];
      case "break":
        return [{ kind: "break" }];
      case "strong":
      case "emphasis":
        return [{ kind: node.type, children: inlines(node.children) }];
      case "delete":
        return [{ kind: "strike", children: inlines(node.children) }];
      case "link": {
        const first = typed(node)[0];
        const parts = first === "<" || first === "[" ? null : splitAddress(node);
        return parts ? inlines(parts) : link(node, node);
      }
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
        return [endnotes!.reference(node.identifier, typed(node), placeOf(node))];
    }
  };

  const textOf = (node: Nodes & { readonly children: readonly PhrasingContent[] }): readonly Inline[] =>
    settleText(inlines(node.children));

  const list = (node: List): Block => {
    const loose = node.spread === true || node.children.some((item) => item.spread === true);
    return {
      kind: "list",
      line: lineOf(node),
      start: node.ordered === true ? node.start ?? 1 : null,
      items: node.children.map((item): ListItem<RawBlock> => {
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

  let emptyCells = 0;

  /** Rows are as long as the first one, as on GitHub. */
  const table = ({ align = [], children, ...node }: Table): Block => {
    const width = children[0]?.children.length ?? 0;
    const [head = [], ...rows] = children.map((row, index) => {
      const missing = Math.max(0, width - row.children.length);
      if (emptyCells <= EMPTY_CELLS && emptyCells + missing > EMPTY_CELLS) {
        report("unsupported", placeOf(row), `More than ${EMPTY_CELLS} missing cells are not filled in.`);
      }
      emptyCells += missing;
      const length = emptyCells > EMPTY_CELLS ? Math.min(width, row.children.length) : width;
      return Array.from({ length }, (_, column): TableCell => {
        const cell = row.children[column];
        return {
          header: index === 0,
          align: align?.[column] ?? null,
          columns: 1,
          rows: 1,
          content: cell ? textOf(cell) : [],
          blocks: [],
        };
      });
    });
    return { kind: "table", line: lineOf({ ...node, children }), head: [head], rows };
  };

  const block = (node: RootContent): readonly Block[] => {
    const line = lineOf(node);
    if (tooDeep.has(node)) {
      return [{ kind: "paragraph", line, content: [unsupported(node, `Nesting of more than ${DEEPEST} levels`)] }];
    }
    switch (node.type) {
      case "display":
        return [equation(node)];
      case "paragraph":
        return [paragraph(line, textOf(node))];
      case "heading":
        return [{ kind: "heading", line, depth: node.depth, anchorText: headingText(node.children), content: textOf(node) }];
      case "blockquote": {
        const [first, ...rest] = node.children;
        if (syntax?.alerts && first?.type === "paragraph") {
          const [start, ...tail] = first.children;
          const marker = start?.type === "text" && /^\[!(NOTE|IMPORTANT|CAUTION|TIP|WARNING)\](?=\s|$)[ \t]*\n?/i.exec(start.value);
          const directive = marker && syntax.alerts[marker[1]!.toUpperCase()];
          if (directive && marker && start?.type === "text") {
            hasRawBlocks = true;
            const [name, head = ""] = directive.split(" ", 2);
            const value = start.value.slice(marker[0].length);
            const children = value ? [{ ...start, value }, ...tail] : tail;
            const body = blocks(rest);
            return [{ kind: "raw", line, name: name!, head, preset: {},
              body: children.length ? [paragraph(line + Number(marker[0].endsWith("\n")), textOf({ ...first, children })), ...body] : body }];
          }
        }
        return [{ kind: "quote", line, blocks: blocks(node.children) }];
      }
      case "list":
        return [list(node)];
      case "thematicBreak":
        return [{ kind: "rule", line }];
      case "table":
        return [table(node)];
      case "footnoteDefinition":
      case "definition":
        return [];
      case "html":
        return blocks([node]);
      case "directive": {
        hasRawBlocks = true;
        const [, name = "", head = ""] = /^:::([\w-]*)[ \t]*(.*)$/.exec(node.value) ?? [];
        return [{ kind: "raw", name, line, head, body: [] }];
      }
      case "code": {
        const language = node.lang ?? "";
        if (syntax?.fences.includes(language.toLowerCase())) {
          hasRawBlocks = true;
          const head = typed(node).split("\n", 1)[0]!.replace(/^(?:`+|~+)[ \t]*\S+[ \t]*/, "");
          return [{ kind: "raw", name: language.toLowerCase(), line, head, body: node.value }];
        }
        const listing: Listing = {
          kind: "listing", ...placeOf(node), language, meta: node.meta ?? "", text: node.value,
        };
        listings.push(listing);
        return [listing];
      }
      default:
        return [{ kind: "paragraph", line, content: [unsupported(node, `\`${node.type}\``)] }];
    }
  };

  /** Raw HTML may hold the blocks after it, so all blocks beside it are read with it. */
  const blocks = (nodes: readonly RootContent[]): readonly Block[] => {
    const parsed = flow(nodes);
    return nodes.some(node => node.type === "directive") ? groupContainers(parsed, containers, report) : parsed;
  };

  const flow = (nodes: readonly RootContent[]): readonly Block[] => {
    if (!nodes.some((node) => node.type === "html" || startsDrawing(node))) return nodes.flatMap(block);
    const pieces: Piece[] = [];
    let after = 0;
    let hasEnd = true;
    for (const [index, node] of nodes.entries()) {
      if (index < after) continue;
      if (node.type !== "html" && !startsDrawing(node)) {
        pieces.push({ kind: "blocks", read: () => block(node) });
        continue;
      }
      // For Markdown a drawing ends at its first blank line, so take it from the source.
      const isOpen = node.type !== "html" || count(node.value, /<svg[\s>]/gi) > count(node.value, /<\/svg/gi);
      const last = isOpen && hasEnd ? nodes.findIndex((other, at) => at >= index && /<\/svg\s*>/i.test(typed(other))) : -1;
      // Without an end after this one there is none after the next either.
      if (isOpen && last < 0) hasEnd = false;
      const end = nodes[last];
      after = end ? last + 1 : index + 1;
      pieces.push(htmlPiece(node, end ? source.slice(startOf(node), endOf(end)) : node.type === "html" ? node.value : typed(node)));
    }
    const result = html.blocks(pieces);
    const name = syntax?.disclosure;
    if (!name) return result;
    const convert = (item: Block): Block => {
      if (item.kind !== "container") return item;
      const body = item.blocks.map(convert);
      if (item.tag !== "details") return { ...item, blocks: body };
      hasRawBlocks = true;
      const first = body[0];
      const summary = first?.kind === "container" && first.tag === "summary" ? first : undefined;
      return { kind: "raw", name, line: item.line, head: "",
        preset: { open: !!item.open, title: summary ? canonicalText(summary.content) : "" },
        body: summary ? [...summary.blocks, ...body.slice(1)] : body };
    };
    return result.map(convert);
  };

  /** Whether a paragraph is a drawing: its first tag has more after it on the line. */
  const startsDrawing = (node: RootContent): boolean => {
    const first = node.type === "paragraph" ? node.children[0] : undefined;
    return first?.type === "html" && /^<svg[\s>]/i.test(first.value);
  };

  const body = blocks(tree.children);
  return { blocks: endnotes?.append(body, blocks) ?? body, hasRawBlocks, listings, equations, report, problems: all, resources: units.resources(), frontMatter };
}

/** Match the published heading fragments. Inline tags contribute no letters,
 * even when the HTML reader shows an unknown tag literally. */
function headingText(content: readonly PhrasingContent[]): string {
  return content.map((node): string => {
    if ("children" in node) return headingText(node.children);
    switch (node.type) {
      case "text":
      case "formula":
      case "rawValue":
        return node.value;
      case "inlineCode":
        return "`" + node.value + "`";
      case "break":
        return " ";
      case "image":
      case "imageReference":
        return "[" + (node.alt ?? "") + "]";
      case "html":
        return "<>";
      case "footnoteReference":
        return "";
    }
  }).join("");
}

const DEEPEST = 100;
/** Cells that a document may leave out of its tables. Short rows make a page far longer than its source. */
const EMPTY_CELLS = 100_000;

/** Looks level by level, without recursion. */
function isTooDeep(node: Nodes): boolean {
  let level: readonly Nodes[] = [node];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > DEEPEST) return true;
    level = level.flatMap((parent): readonly Nodes[] => "children" in parent ? parent.children : []);
  }
  return false;
}

const startOf = (node: Nodes): number => node.position?.start.offset ?? 0;
const endOf = (node: Nodes): number => node.position?.end.offset ?? 0;
const lineOf = (node: Nodes): number => placeOf(node).line;

const placeOf = ({ position }: Nodes): Place =>
  position ? { line: position.start.line, column: position.start.column } : { line: 1, column: 1 };

const count = (text: string, pattern: RegExp): number => [...text.matchAll(pattern)].length;

/** Link definitions by identifier. The first of several wins, as in CommonMark. */
function definitionsIn(nodes: readonly Nodes[]): ReadonlyMap<string, Definition> {
  const found = new Map<string, Definition>();
  const visit = (node: Nodes): void => {
    if (node.type === "definition" && !found.has(node.identifier)) found.set(node.identifier, node);
    if ("children" in node) node.children.forEach(visit);
  };
  nodes.forEach(visit);
  return found;
}
