// What a chapter request asks for and what the reader can show for it.

import type { FileContent, FileType } from "@/types/content.domain";

/** A page missing in the selected edition; `shown` is rendered instead. */
export interface UntranslatedNotice {
  requested: string;
  shown: string;
}

/** `unreadable`: this device's storage did not answer; the chapter may be there. */
export type ChapterError = "offline" | "failed" | "unreadable";

export type ChapterOutcome =
  /** A newer navigation claimed the reader while this request was in flight. */
  | { kind: "stale" }
  /** The path does not exist; open the book's real first chapter instead. */
  | { kind: "redirect"; path: string }
  | { kind: "error"; error: ChapterError }
  | { kind: "loaded"; data: FileContent; untranslated: UntranslatedNotice | null };

export interface ChapterRequest {
  section?: string | undefined;
  path: string;
  lang: string;
  rendition: string;
}

export function chapterUrl({ path, lang, rendition }: ChapterRequest): string {
  return `/api/file?path=${encodeURIComponent(path)}&lang=${
    encodeURIComponent(lang)
  }&rendition=${encodeURIComponent(rendition)}`;
}

/** What the reader currently has of the open chapter. */
export interface ChapterState {
  /** Committed with the body, independent of a pending navigation. */
  readonly owner?: ChapterRequest | undefined;
  readonly published?: import("./article.domain.ts").Published | undefined;
  readonly fileType: FileType;
  /** Rendered body; null while the first chapter is loading. */
  readonly content: string | null;
  readonly untranslated: UntranslatedNotice | null;
  readonly error: ChapterError | null;
}

export const NO_CHAPTER: ChapterState = {
  fileType: "markdown",
  content: null,
  untranslated: null,
  error: null,
};
