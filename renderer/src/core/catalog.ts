import type { ComponentDefinition, Problem } from "../contract/component.domain.ts";
import type { Block, Inline, RawBlock, SourceBlock, TableRow } from "./model.domain.ts";

export interface Catalog {
  readonly containers: Readonly<Record<string, readonly string[]>>;
  readonly fences: readonly string[];
  readonly alerts?: Readonly<Record<string, string>>;
  readonly disclosure?: string;
  readonly strict?: boolean;
  read(tree: readonly SourceBlock[], lang: string): Promise<{
    readonly blocks: readonly Block[];
    readonly problems: readonly Problem[];
  }>;
  get(name: string, version: number): ComponentDefinition | undefined;
}

export interface Readers {
  readonly block: (raw: RawBlock, children: readonly Block[]) => Block;
  readonly children?: (raw: RawBlock, body: readonly SourceBlock[]) => readonly Block[];
  readonly value?: (text: string, line: number) => Extract<Inline, { kind: "value" }> | undefined;
}

/** A bottom-up reader for catalogs without scopes. Retain the identity of formulas and listings. */
export function readBlocks(tree: readonly SourceBlock[], readers: Readers): readonly Block[] {
  const inline = (unit: Inline): Inline => {
    if (unit.kind === "raw") return readers.value?.(unit.text, unit.line ?? 1) ?? { kind: "text", text: unit.text };
    return "children" in unit ? { ...unit, children: unit.children.map(inline) } : unit;
  };
  const row = (cells: TableRow<RawBlock>): TableRow => cells.map(cell => ({
    ...cell, content: cell.content.map(inline), blocks: cell.blocks.map(read),
  }));
  const read = (block: SourceBlock): Block => {
    switch (block.kind) {
      case "raw":
        return readers.block(block, typeof block.body === "string" ? [] : readers.children?.(block, block.body) ?? block.body.map(read));
      case "container":
        return { ...block, content: block.content.map(inline), blocks: block.blocks.map(read) };
      case "quote":
        return { ...block, blocks: block.blocks.map(read) };
      case "list":
        return { ...block, items: block.items.map(item => ({
          ...item, content: item.content.map(inline), blocks: item.blocks.map(read),
        })) };
      case "table":
        return { ...block, head: block.head.map(row), rows: block.rows.map(row) };
      case "paragraph":
      case "heading":
        return { ...block, content: block.content.map(inline) };
      default:
        return block;
    }
  };
  return tree.map(read);
}
