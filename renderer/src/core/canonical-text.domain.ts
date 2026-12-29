import type { Block, Inline, TableRow } from "./model.domain.ts";

/** The text that a block id, a narrator and a search use: as shown, spaces collapsed. */
export function canonicalText(content: readonly Inline[]): string {
  return rawText(content).replace(/\s+/gu, " ").trim();
}

/** A table's words: a tab between cells, a line break between rows. */
export function tableText({ head, rows }: Extract<Block, { readonly kind: "table" }>): string {
  const row = (cells: TableRow): string => cells.map(({ content }) => canonicalText(content)).join("\t");
  const text = [...head, ...rows].map(row).join("\n");
  return text.trim() === "" ? "" : text;
}

function rawText(content: readonly Inline[]): string {
  return content.map((inline): string => {
    switch (inline.kind) {
      case "text":
      case "code":
        return inline.text;
      case "break":
        return " ";
      // It has no words in the page. A block that is only an image says its `alt`.
      case "image":
        return "";
      case "element":
      case "link":
      case "strong":
      case "emphasis":
      case "strike":
        return rawText(inline.children);
    }
  }).join("");
}
