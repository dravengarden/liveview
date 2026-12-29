import type { FootnoteCall, Formula } from "../contract/blocks.domain.ts";
import type { Block, Inline, TableRow } from "./model.domain.ts";

/** The text that a block id, a narrator and a search use: as shown, spaces collapsed. */
export function canonicalText(content: readonly Inline[], formulas: Formula[] = [], offset = 0, calls?: FootnoteCall[]): string {
  const units: (string | number)[] = [];
  const text = rawText(content, units).replace(/\s+/gu, " ").trim();
  if (!units.length) return text;
  // Markdown replaces NUL, so even a literal U+FFFC cannot be mistaken for math.
  let next = 0;
  return text.replaceAll("\0", (_, at: number) => {
    const unit = units[next++]!;
    if (typeof unit === "number") {
      calls?.push({ number: unit, at: offset + at });
      const label = String(unit);
      offset += label.length - 1;
      return label;
    }
    formulas.push({ at: offset + at, tex: unit });
    return "\uFFFC";
  });
}

/** A table's words: a tab between cells, a line break between rows. */
export function tableText({ head, rows }: Extract<Block, { readonly kind: "table" }>, formulas: Formula[], calls?: FootnoteCall[]): string {
  let offset = 0;
  const row = (cells: TableRow): string => cells.map(({ content }) => {
    const cell = canonicalText(content, formulas, offset, calls);
    offset += cell.length + 1; // A tab or a newline.
    return cell;
  }).join("\t");
  const text = [...head, ...rows].map(row).join("\n");
  return text.trim() === "" ? "" : text;
}

function rawText(content: readonly Inline[], units: (string | number)[]): string {
  return content.map((inline): string => {
    if (inline.kind === "link" && inline.call) {
      units.push(inline.call.number);
      return "\0";
    }
    switch (inline.kind) {
      case "math":
        units.push(inline.tex);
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
        return rawText(inline.children, units);
    }
  }).join("");
}
