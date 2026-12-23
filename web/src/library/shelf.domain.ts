// The shelf's vocabulary: its orderings and its cards.

import type { Book } from "@/types/content.domain";

/** How the bookshelf is ordered:
 *  - `updated`: most recently added or edited content first
 *  - `read`: most recently opened (reading or listening) first
 *  - `added`: most recently first appeared on the shelf
 *  - `name`: by title, A→Z (locale-aware) */
export type ShelfSort = "updated" | "read" | "added" | "name";

/** Every order, as offered to the reader. */
export const SHELF_SORTS: readonly ShelfSort[] = ["updated", "read", "added", "name"];
export const DEFAULT_SHELF_SORT: ShelfSort = "updated";

/** How the bookshelf is grouped: one flat list, or a section per collection. */
export type ShelfGroup = "none" | "collection";
export const DEFAULT_SHELF_GROUP: ShelfGroup = "none";

// A corrupt or legacy stored value snaps to the default rather than selecting
// an unknown order.
export const parseShelfSort = (raw: string): ShelfSort =>
  SHELF_SORTS.find((sort) => sort === raw) ?? DEFAULT_SHELF_SORT;
export const parseShelfGroup = (raw: string): ShelfGroup =>
  raw === "collection" ? raw : DEFAULT_SHELF_GROUP;

/** Stored names of collapsed groups; anything malformed reads as none. */
export function parseCollapsedGroups(raw: string): ReadonlySet<string> {
  try {
    const names: unknown = JSON.parse(raw);
    return new Set(
      Array.isArray(names) ? names.filter((name): name is string => typeof name === "string") : [],
    );
  } catch {
    return new Set();
  }
}

/** The shelf splits into three mutually-exclusive kinds, each with its own card
 *  treatment and filter chip. A `book.toml` book that ships an audio rendition
 *  is an "audiobook" — it still carries text, but the listen affordance is its
 *  defining feature on the shelf, so it gets the headphones card and lives under
 *  the 有声书 filter (not double-counted under books). A `book.toml` book with no
 *  audio is a plain "book"; a raw `[[book]]`/`[[mount]]` tree is "docs". */
export type Category = "book" | "audiobook" | "docs";

/** A single shelf card — ONE per book. A book that ships both text and audio is
 *  a single "book" card with an audio badge (`hasAudio`); it opens in whichever
 *  rendition you last used (the in-book navbar switches between them). An
 *  audio-ONLY book is an "audiobook" card; a raw `[[book]]`/`[[mount]]` tree is
 *  a "docs" card. */
export interface ShelfEntry {
  book: Book;
  category: Category;
  hasAudio: boolean;
  hasText: boolean;
}

export function shelfEntries(books: Book[]): ShelfEntry[] {
  const out: ShelfEntry[] = [];
  for (const b of books) {
    const audio = b.renditions.some((r) => r.kind === "audio");
    const text = b.renditions.some((r) => r.kind === "text");
    const category: Category = !b.manifest
      ? "docs"
      : audio && !text
      ? "audiobook"
      : "book";
    out.push({ book: b, category, hasAudio: audio, hasText: text });
  }
  return out;
}
