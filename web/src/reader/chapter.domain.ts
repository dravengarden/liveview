// What a chapter request asks for and what the reader can show for it.

import type { FileContent } from "@/types/content.domain";

/** A page missing in the selected edition; `shown` is rendered instead. */
export interface UntranslatedNotice {
  requested: string;
  shown: string;
}

export type ChapterError = "offline" | "failed";

export type ChapterOutcome =
  /** A newer navigation claimed the reader while this request was in flight. */
  | { kind: "stale" }
  /** The path does not exist; open the book's real first chapter instead. */
  | { kind: "redirect"; path: string }
  | { kind: "error"; error: ChapterError }
  | { kind: "loaded"; data: FileContent; untranslated: UntranslatedNotice | null };

export interface ChapterRequest {
  path: string;
  lang: string;
  rendition: string;
}

export function chapterUrl({ path, lang, rendition }: ChapterRequest): string {
  return `/api/file?path=${encodeURIComponent(path)}&lang=${
    encodeURIComponent(lang)
  }&rendition=${encodeURIComponent(rendition)}`;
}
