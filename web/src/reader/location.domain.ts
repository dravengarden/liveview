// Reader location rules: the URL hash scheme and the resume-slot format. The
// functions that touch `window` and storage live in location.ts.

import type { Book } from "@/types/content.domain";

export interface HashState {
  path: string | null;
  lang: string | null;
  rendition: string | null;
}

const EMPTY: HashState = { path: null, lang: null, rendition: null };

/** The book a virtual document path belongs to: its first segment. */
export function bookSlugOf(path: string): string {
  return path.split("/")[0] ?? "";
}

// Hash scheme: `#<encoded-path>` for a file, optionally `&lang=<code>` to pin
// a language edition and `&rendition=<kind>` to pin a reading mode.
// `encodeURIComponent` escapes `&`/`=`, so the path segment can never collide
// with the `&lang=`/`&rendition=` separators.
export function parseHash(hash: string): HashState {
  if (!hash.startsWith("#")) return EMPTY;
  const body = hash.slice(1);
  if (!body) return EMPTY;
  const parts = body.split("&");
  const path = decodeURIComponent(parts[0] ?? "") || null;
  let lang: string | null = null;
  let rendition: string | null = null;
  for (const seg of parts.slice(1)) {
    if (seg.startsWith("lang=")) {
      lang = decodeURIComponent(seg.slice(5)) || null;
    } else if (seg.startsWith("rendition=")) {
      rendition = decodeURIComponent(seg.slice(10)) || null;
    }
  }
  return { path, lang, rendition };
}

export function buildHash(
  path: string | null,
  lang: string | null,
  rendition: string | null,
): string {
  if (!path) return "";
  let h = `#${encodeURIComponent(path)}`;
  if (lang) h += `&lang=${encodeURIComponent(lang)}`;
  if (rendition) h += `&rendition=${encodeURIComponent(rendition)}`;
  return h;
}

/**
 * The tokens a chapter writes into the hash. The language is always pinned:
 * a missing `lang` is re-derived on restore from the UI language, not from the
 * book's default edition, so omitting it would flip a book whose default
 * differs from the UI language on reload. The rendition is omitted when it is
 * the book's default, because the restore default matches that omission.
 */
export function hashTokens(
  lang: string,
  rendition: string,
  book: Pick<Book, "default_rendition"> | undefined,
): { lang: string | null; rendition: string | null } {
  return {
    lang: lang || null,
    rendition: book && rendition !== book.default_rendition ? rendition : null,
  };
}

export interface ResumeLocation {
  path: string;
  lang: string | null;
  rendition: string | null;
}

export function parseResume(raw: string | null): ResumeLocation | null {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<ResumeLocation>) : null;
    return v && typeof v.path === "string" && v.path
      ? { path: v.path, lang: v.lang ?? null, rendition: v.rendition ?? null }
      : null;
  } catch {
    return null;
  }
}

/** Where the reader is. */
export interface ReaderLocation {
  /** The chapter shown, or null on the shelf. */
  readonly path: string | null;
  /** The *selected* edition; the chapter may be shown in another one when the
   *  page is untranslated. */
  readonly lang: string;
  /** The rendition shown (text or audio). */
  readonly rendition: string;
  /** The id of the section that a link opened the chapter at. It belongs to that
   *  one move: neither the URL nor the resume slot keeps it. */
  readonly section?: string;
}

export const ON_SHELF: ReaderLocation = { path: null, lang: "", rendition: "text" };
