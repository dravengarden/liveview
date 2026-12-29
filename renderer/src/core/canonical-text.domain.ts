import type { Formula } from "../contract/blocks.domain.ts";
import type { Block, Inline, TableRow } from "./model.domain.ts";

/** The text that a block id, a narrator and a search use: as shown, spaces collapsed. */
export function canonicalText(content: readonly Inline[], formulas: Formula[] = [], offset = 0): string {
  const equations: string[] = [];
  const text = rawText(content, equations).replace(/\s+/gu, " ").trim();
  if (!equations.length) return text;
  // Markdown replaces NUL, so even a literal U+FFFC cannot be mistaken for math.
  let next = 0;
  return text.replaceAll("\0", (_, at: number) => {
    formulas.push({ at: offset + at, tex: equations[next++]! });
    return "\uFFFC";
  });
}

/** A table's words: a tab between cells, a line break between rows. */
export function tableText({ head, rows }: Extract<Block, { readonly kind: "table" }>, formulas: Formula[]): string {
  let offset = 0;
  const row = (cells: TableRow): string => cells.map(({ content }) => {
    const cell = canonicalText(content, formulas, offset);
    offset += cell.length + 1; // A tab or a newline.
    return cell;
  }).join("\t");
  const text = [...head, ...rows].map(row).join("\n");
  return text.trim() === "" ? "" : text;
}

function rawText(content: readonly Inline[], equations: string[]): string {
  return content.map((inline): string => {
    switch (inline.kind) {
      case "math":
        equations.push(inline.tex);
        return "\0";
      case "text":
      case "value":
      case "raw":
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
        return rawText(inline.children, equations);
    }
  }).join("");
}
