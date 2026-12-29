import type { Json } from "../../contract/component.domain.ts";

export const labels = {
  en: { key: "Key idea", note: "Note", prereq: "Before you read", warning: "Watch out" },
  zh: { key: "关键", note: "补充", prereq: "开始之前", warning: "注意" },
};

function word(input: Json, key: string): string | undefined {
  if (!input || typeof input !== "object" || !Object.hasOwn(input, key)) return;
  const value = (input as Readonly<Record<string, Json>>)[key];
  return typeof value === "string" ? value : undefined;
}

export const tone = (props: Json): string => word(props, "kind") ?? "note";
export const titleOf = (props: Json, words: Json): string => word(props, "title") ?? word(words, tone(props)) ?? "";
