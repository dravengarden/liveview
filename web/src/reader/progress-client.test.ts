import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "@/testing/dom.ts";

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

type Rows = readonly { path: string; scroll: number; updated_at: number }[];
const rowsOf = (rows: Rows) => (): Promise<Response> => Promise.resolve(Response.json(rows));

test("a relaunch reopens a chapter where this device left it, not where older rows say", () =>
  withDocument(async () => {
    const { createReadingProgress } = await import("./progress.ts");
    const path = "book/01.md";
    // The local copy of the server's rows, as an earlier launch stored it.
    const older = rowsOf([{ path, scroll: 0.1, updated_at: Date.now() - 60_000 }]);

    const before = createReadingProgress(older);
    await before.loadBook("book");
    assert.equal(before.savedScroll(path), 0.1);
    before.save(path, 0.6);

    // The process is killed here: nothing is flushed.
    const after = createReadingProgress(older);
    assert.equal(after.savedScroll(path), 0.6);
    await after.loadBook("book");
    assert.equal(after.savedScroll(path), 0.6);

    // Another device read on since.
    const elsewhere = createReadingProgress(
      rowsOf([{ path, scroll: 0.9, updated_at: Date.now() + 60_000 }]),
    );
    await elsewhere.loadBook("book");
    assert.equal(elsewhere.savedScroll(path), 0.9);
    await settle();
  }));

test("only the latest positions are kept, and damaged storage is ignored", () =>
  withDocument(async () => {
    const { createReadingProgress } = await import("./progress.ts");
    const progress = createReadingProgress(rowsOf([]));
    for (let i = 0; i < 120; i++) progress.save(`book/${i}.md`, 0.5);
    const relaunched = createReadingProgress();
    assert.equal(relaunched.savedScroll("book/0.md"), undefined);
    assert.equal(relaunched.savedScroll("book/119.md"), 0.5);

    for (const damaged of ["{", "null", '{"a":1}', '[null,{"path":1}]']) {
      localStorage.setItem("lv-reading-positions", damaged);
      assert.equal(createReadingProgress().savedScroll("book/119.md"), undefined);
    }
    await settle();
  }));

test("a chapter without a position from this device is restored from the server's row", () =>
  withDocument(async () => {
    const { createReadingProgress } = await import("./progress.ts");
    const path = "book/01.md";
    // What an update from a bundle that kept no positions finds: the local copy
    // of the rows is older than the server's.
    const reads: unknown[] = [];
    const progress = createReadingProgress((_url, { onLate: _late, ...options } = {}) => {
      reads.push(options);
      const scroll = options?.cacheFirst ? 0.1 : 0.6;
      return rowsOf([{ path, scroll, updated_at: scroll * 1000 }])();
    });
    await progress.loadBook("book", path);
    assert.equal(progress.savedScroll(path), 0.6);

    progress.save(path, 0.8);
    await progress.loadBook("book", path);
    // Asked again, but not waited for.
    assert.deepEqual(reads, [{ fresh: true }, { fresh: true }, { cacheFirst: true }]);
    assert.equal(progress.savedScroll(path), 0.8);
    await settle();
  }));

test("the server's row still arrives after the local copy had to answer", () =>
  withDocument(async () => {
    const { createReadingProgress } = await import("./progress.ts");
    const path = "book/01.md";
    const late: ((response: Response) => void)[] = [];
    const progress = createReadingProgress((_url, options) => {
      if (options?.onLate) late.push(options.onLate);
      return rowsOf([{ path, scroll: 0.1, updated_at: 1_000 }])();
    });
    let arrived = 0;
    const stop = progress.watchPosition(path, () => void arrived++);
    await progress.loadBook("book", path);
    assert.deepEqual([progress.savedScroll(path), arrived], [0.1, 1]);

    const answer = (scroll: number, updated_at: number): Promise<void> => {
      late[0]!(Response.json([{ path, scroll, updated_at }]));
      return settle();
    };
    await answer(0.6, 2_000);
    assert.deepEqual([progress.savedScroll(path), arrived], [0.6, 2]);
    // The same row again changes nothing.
    await answer(0.6, 2_000);
    assert.equal(arrived, 2);

    // Read here since: an older row is ignored, and a newer one is
    // announced as before; the article does not move a reader who has moved.
    progress.save(path, 0.7);
    await answer(0.8, 3_000);
    assert.equal(progress.savedScroll(path), 0.7);
    await answer(0.9, Date.now() + 60_000);
    assert.deepEqual([progress.savedScroll(path), arrived], [0.9, 3]);
    stop();
  }));
