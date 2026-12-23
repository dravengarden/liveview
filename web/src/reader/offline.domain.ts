// What can still be read without the server, from the replica paths of the
// downloaded text chapters (`<slug>/text/<lang>/<file>`). Null means online, or
// that the replica cannot tell: nothing is marked then.

import type { Book } from "@/types/content.domain";
import type { ReaderLocation } from "./location.domain.ts";

type StoredPaths = ReadonlySet<string> | null;

/** Whether a chapter of the open book was not downloaded, so the contents can
 *  show where to go instead of letting the reader find out one tap at a time. */
export function chapterUnavailable(
  stored: StoredPaths,
  { lang, rendition }: Pick<ReaderLocation, "lang" | "rendition">,
  book: Book | null,
): ((path: string) => boolean) | undefined {
  if (!stored || rendition !== "text") return undefined;
  const fallback = book?.renditions.find((r) => r.kind === "text")?.default_lang;
  return (path) => {
    const slash = path.indexOf("/");
    if (slash < 0) return false;
    const slug = path.slice(0, slash);
    const file = path.slice(slash + 1);
    // The server falls back to the default edition for an untranslated page.
    return !stored.has(`${slug}/text/${lang}/${file}`) &&
      !(fallback && stored.has(`${slug}/text/${fallback}/${file}`));
  };
}

/** The books of which no text chapter was downloaded. */
export function unavailableBooks(
  stored: StoredPaths,
  books: readonly Book[],
): ReadonlySet<string> | undefined {
  if (!stored) return undefined;
  const readable = new Set([...stored].map((path) => path.slice(0, path.indexOf("/"))));
  // Only text can be judged from here; an audio-only book stays as is.
  return new Set(
    books
      .filter((b) => b.renditions.some((r) => r.kind === "text") && !readable.has(b.slug))
      .map((b) => b.slug),
  );
}
