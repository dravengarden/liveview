import type { Json } from "../../contract/component.domain.ts";

export const labels = { zh: "行", en: "Line" };
export function noteTitle(lines: Json | undefined, label: Json): string {
  return label === labels.zh ? "第 " + lines + " 行" : (/^\d+$/.test(String(lines)) ? "Line " : "Lines ") + lines;
}
