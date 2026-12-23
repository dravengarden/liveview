// Audio generation on the server, as the sync strip and its details show it.

/** Per-book audio-generation counts (from `/api/tasks`). */
export interface BookAudioStatus {
  readonly slug: string;
  readonly done: number;
  readonly total: number;
  readonly pending: number;
  readonly failed: number;
}

type Totals = Omit<BookAudioStatus, "slug">;

export interface SyncStatus {
  /** Per-book audio rollup, books with any tasks only. */
  readonly books: readonly BookAudioStatus[];
  /** Global totals (summed over books). */
  readonly global: Totals;
  /** Offline prefetches in flight; 0 = idle. */
  readonly prefetching: number;
}

export const NOTHING_SYNCING: SyncStatus = {
  books: [],
  global: { done: 0, total: 0, pending: 0, failed: 0 },
  prefetching: 0,
};

/** One row of the `/api/tasks` response. */
export interface RollupRow {
  readonly book_slug: string | null;
  readonly done: number;
  readonly total: number;
  readonly pending: number;
  readonly failed: number;
}

/** Rows without a book are library-wide jobs, which no reader waits for. */
export function rollUp(rows: readonly RollupRow[]): Pick<SyncStatus, "books" | "global"> {
  const books = rows.flatMap(({ book_slug: slug, done, total, pending, failed }) =>
    slug === null ? [] : [{ slug, done, total, pending, failed }]
  );
  const global = books.reduce<Totals>(
    (sum, book) => ({
      done: sum.done + book.done,
      total: sum.total + book.total,
      pending: sum.pending + book.pending,
      failed: sum.failed + book.failed,
    }),
    NOTHING_SYNCING.global,
  );
  return { books, global };
}

/** What the collapsed strip reports. A book has a goal to fill toward; the
 *  library is an ambient cue without a count. */
export type SyncStrip =
  | { readonly scope: "book"; readonly done: number; readonly total: number }
  | { readonly scope: "library" };

export function percent(done: number, total: number): number {
  return total > 0 ? Math.round((done / total) * 100) : 0;
}

/** The strip for the open book, or for the shelf when `bookSlug` is null.
 *
 *  A progress bar must map to a goal the READER owns, so inside a book only
 *  that book counts and the strip goes silent the moment it is done, even while
 *  other books keep generating. Routine offline prefetch never shows it. */
export function syncStrip(status: SyncStatus, bookSlug: string | null): SyncStrip | undefined {
  if (bookSlug === null) return status.global.pending > 0 ? { scope: "library" } : undefined;
  const book = status.books.find(({ slug }) => slug === bookSlug);
  return book && book.pending > 0
    ? { scope: "book", done: book.done, total: book.total }
    : undefined;
}

/** The books the details list: still generating, or with failed chapters. */
export function unfinishedBooks(status: SyncStatus): readonly BookAudioStatus[] {
  return status.books.filter((book) => book.pending > 0 || book.failed > 0);
}
