import { test } from "bun:test";
import assert from "node:assert/strict";
import { NOTHING_SYNCING, rollUp, syncStrip, unfinishedBooks } from "./narration.domain.ts";

const row = (book_slug: string | null, done: number, total: number, pending: number, failed = 0) => ({
  book_slug,
  done,
  total,
  pending,
  failed,
});
const status = (...rows: ReturnType<typeof row>[]) => ({ ...NOTHING_SYNCING, ...rollUp(rows) });

test("the rollup keeps books only and sums them", () => {
  const { books, global } = rollUp([row("a", 1, 3, 2), row(null, 9, 9, 9), row("b", 4, 5, 0, 1)]);
  assert.deepEqual(books.map(({ slug }) => slug), ["a", "b"]);
  assert.deepEqual(global, { done: 5, total: 8, pending: 2, failed: 1 });
});

test("inside a book the strip tracks that book alone; the shelf cue has no count", () => {
  const both = status(row("open", 2, 4, 2), row("other", 0, 9, 9));
  assert.deepEqual(syncStrip(both, "open"), { scope: "book", done: 2, total: 4 });
  assert.deepEqual(syncStrip(both, null), { scope: "library" });

  const openDone = status(row("open", 4, 4, 0), row("other", 0, 9, 9));
  assert.equal(syncStrip(openDone, "open"), undefined);
  assert.equal(syncStrip(openDone, "unknown"), undefined);
  assert.equal(syncStrip({ ...NOTHING_SYNCING, prefetching: 3 }, null), undefined);
});

test("the details list generating and failed books, not finished ones", () => {
  const books = unfinishedBooks(status(row("a", 1, 2, 1), row("b", 2, 2, 0), row("c", 1, 2, 0, 1)));
  assert.deepEqual(books.map(({ slug }) => slug), ["a", "c"]);
});
