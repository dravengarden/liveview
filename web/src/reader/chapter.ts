// Loading one reader chapter: the response decision and the stale-request
// guard. Pure of state so every outcome is testable; chapter-store.ts
// applies the outcome to the reader.

import { bookSlugOf } from "./location.domain.ts";
import { UNREADABLE_HEADER } from "@/replica/schema.domain.ts";
import type { FileContent } from "@/types/content.domain";
import { type ChapterOutcome, type ChapterRequest, chapterUrl } from "./chapter.domain";

export interface ChapterDeps {
  /** Fetch the chapter body (with its own transient retry). */
  fetch: (url: string) => Promise<Response>;
  /** Reads cannot reach the server right now. */
  offline: () => boolean;
  /** The book's first spine chapter for a rendition, if known. */
  firstChapter: (slug: string, rendition: string) => Promise<string | null>;
  /** Whether this request still owns the reader. */
  current: () => boolean;
}

/**
 * Fetch a chapter and decide what the reader shows.
 *
 * A real 404 online is most often the `<slug>/README.md` entry guess for a
 * book without a README, or a stale resume path: redirect to the book's first
 * chapter rather than dead-ending. Any other failure (and every failure while
 * offline) is surfaced, never by leaving the previous chapter silently up. A
 * 504 is a transient or offline miss that already had its bounded retry; it
 * never redirects a valid chapter to the first page.
 */
export async function loadChapter(
  req: ChapterRequest,
  deps: ChapterDeps,
): Promise<ChapterOutcome> {
  try {
    const res = await deps.fetch(chapterUrl(req));
    if (!deps.current()) return { kind: "stale" };
    if (res.headers.has(UNREADABLE_HEADER)) return { kind: "error", error: "unreadable" };
    if (!res.ok) {
      const offline = deps.offline();
      if (!offline && res.status === 404) {
        const first = await deps.firstChapter(bookSlugOf(req.path), req.rendition);
        if (!deps.current()) return { kind: "stale" };
        if (first && first !== req.path) return { kind: "redirect", path: first };
      }
      return { kind: "error", error: offline ? "offline" : "failed" };
    }
    const data = (await res.json()) as FileContent;
    if (!deps.current()) return { kind: "stale" };
    // The server resolves overlay → base and reports the edition it served.
    return {
      kind: "loaded",
      data,
      untranslated: data.lang !== req.lang ? { requested: req.lang, shown: data.lang } : null,
    };
  } catch {
    if (!deps.current()) return { kind: "stale" };
    return { kind: "error", error: deps.offline() ? "offline" : "failed" };
  }
}
