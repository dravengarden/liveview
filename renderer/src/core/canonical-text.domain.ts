import type { Inline } from "./model.domain.ts";

/** The text that a block id, a narrator and a search use: as shown, spaces collapsed. */
export function canonicalText(content: readonly Inline[]): string {
  return rawText(content).replace(/\s+/gu, " ").trim();
}

function rawText(content: readonly Inline[]): string {
  return content.map((inline): string => {
    switch (inline.kind) {
      case "text":
      case "code":
        return inline.text;
      case "break":
        return " ";
      case "link":
      case "strong":
      case "emphasis":
      case "strike":
        return rawText(inline.children);
    }
  }).join("");
}
