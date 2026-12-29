import { type BlockKind, type BlockList, type BlockRecord, type FootnoteCall, type Formula, CONTRACT } from "../contract/blocks.domain.ts";
import { blockDigest, blockIds } from "../contract/digest.domain.ts";
import { createAnchors } from "./anchor.domain.ts";
import { canonicalText, tableText } from "./canonical-text.domain.ts";
import type { Description } from "../contract/component.domain.ts";
import type { Block, ComponentBlock, Inline, ListItem } from "./model.domain.ts";

/** Attributes for the outermost element of a block or list item. */
export interface RootAttributes {
  readonly id?: string;
  readonly "data-block"?: string;
  readonly "data-kind"?: BlockRecord["kind"];
  readonly "data-line"?: number;
  readonly "data-sourcepos"?: string;
}

export interface OutlineEntry {
  readonly depth: 1 | 2 | 3 | 4 | 5 | 6;
  readonly text: string;
  /** The heading's `id` in the page; the fragment of a link to it. */
  readonly anchor: string;
  /** Id of the heading's block. */
  readonly block: string;
}

/** Where everything in a document is: ids, anchors and the outline. */
export interface Placement {
  /** Text of the first level 1 heading. */
  readonly title: string | null;
  /** The headings that are not inside another block. */
  readonly outline: readonly OutlineEntry[];
  readonly list: BlockList;
  readonly roots: ReadonlyMap<Block | ListItem, RootAttributes>;
}

interface Found {
  readonly node: Block | ListItem;
  readonly record: Omit<BlockRecord, "id">;
}

type Descriptions = ReadonlyMap<ComponentBlock, { readonly description: Description }>;

export function placeBlocks(blocks: readonly Block[], lang: string, components: Descriptions, sourceLines = true): Placement {
  const found = blocks.flatMap(block => recordsOf(block, components));
  const ids = blockIds(found.map(({ record }) => record.hash));
  const anchorOf = createAnchors();
  const topLevel = new Set<Block | ListItem>(blocks.flatMap(withAligned));
  const roots = new Map<Block | ListItem, RootAttributes>();
  const records: BlockRecord[] = [];
  const outline: OutlineEntry[] = [];
  for (const [index, { node, record }] of found.entries()) {
    const block = ids[index];
    if (block === undefined) throw new Error("every block has an id");
    records.push({ id: block, ...record });
    const heading = "kind" in node && node.kind === "heading" ? node : null;
    const anchor = heading && anchorOf(heading.anchorText ?? record.text);
    if (heading && anchor !== null && topLevel.has(heading)) {
      outline.push({ depth: heading.depth, text: record.text, anchor, block });
    }
    roots.set(node, {
      ...(anchor === null ? {} : { id: anchor }),
      "data-block": block,
      "data-kind": record.kind,
      ...(sourceLines ? { "data-line": record.line } : {}),
    });
  }
  // Containers without their own record still need a source anchor.
  if (sourceLines) for (const block of blocks) {
    if (!roots.has(block)) roots.set(block, { "data-sourcepos": `${block.line}:1-${block.line}:1` });
  }
  return {
    title: records.find((record) => record.tag === "h1" && !record.footnote)?.text ?? null,
    outline,
    list: { contract: CONTRACT, lang, blocks: records },
    roots,
  };
}

/** What a block says itself, then what the blocks inside it say, in reading order. */
function recordsOf(block: Block, components: Descriptions): readonly Found[] {
  const nested = (child: Block) => recordsOf(child, components);
  switch (block.kind) {
    case "component": {
      const { text, spoken, targets } = components.get(block)!.description;
      const hash = blockDigest("component", text);
      return [
        { node: block, record: {
          kind: "component", tag: "div", hash, text, line: block.line, targets, formulas: [],
          ...(spoken === undefined ? {} : { spoken }),
        } },
        ...Object.values(block.slots).flatMap(slot => slot.flatMap(nested)),
      ];
    }
    case "listing":
      return recordOf(block, "code", "pre", block.text);
    case "math":
      return recordOf(block, "math", "div", block.tex);
    case "paragraph":
      return prose(block, "p", block.content);
    case "heading":
      return prose(block, `h${block.depth}`, block.content);
    case "list":
      return block.items.flatMap((item) => [
        ...prose(item, "li", item.content),
        ...(item.note ? item.blocks.flatMap(nested).map(({ node, record }) =>
          ({ node, record: { ...record, footnote: item.note!.number } })) : item.blocks.flatMap(nested)),
      ]);
    case "quote":
      return block.blocks.flatMap(nested);
    case "container":
      return [...prose(block, block.tag, block.content), ...block.blocks.flatMap(nested)];
    case "table": {
      const formulas: Formula[] = [];
      const calls: FootnoteCall[] = [];
      return [
        ...recordOf(block, "table", "table", tableText(block, formulas, calls), formulas, calls),
        ...[...block.head, ...block.rows].flat().flatMap((cell) => cell.blocks.flatMap(nested)),
      ];
    }
    case "image":
      return recordOf(block, "image", "img", canonicalText([{ kind: "text", text: block.image.alt }]));
    case "drawing":
      return recordOf(block, "image", "svg", block.label ?? "");
    case "rule":
      return [];
  }
}

/** A `div` that only aligns something does not make it less of a top-level block. */
const withAligned = (block: Block): readonly Block[] =>
  block.kind === "container" && block.tag === "div" ? [block, ...block.blocks.flatMap(withAligned)] : [block];

const prose = (node: Found["node"], tag: string, content: readonly Inline[]): readonly Found[] => {
  const formulas: Formula[] = [];
  const calls: FootnoteCall[] = [];
  return recordOf(node, "prose", tag, canonicalText(content, formulas, 0, calls), formulas, calls);
};

/** A block that says nothing, such as an empty list item, has no record. */
function recordOf(node: Found["node"], kind: BlockKind, tag: string, text: string, formulas: readonly Formula[] = [], calls?: readonly FootnoteCall[]): readonly Found[] {
  if (text === "") return [];
  const hash = blockDigest(kind, text, formulas);
  const table = "kind" in node && node.kind === "table" ? { headerRows: node.head.length } : {};
  return [{ node, record: { hash, kind, tag, text, ...table, ...(calls?.length ? { footnoteCalls: calls } : {}),
    ...("kind" in node && node.kind === "listing" && node.spoken !== undefined ? { spoken: node.spoken } : {}), formulas, targets: [], line: node.line } }];
}
