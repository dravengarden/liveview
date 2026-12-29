// A chapter whose position is on a slow server: navigation, the progress client
// and the article host together, on a clock that the test moves.

import { test } from "bun:test";
import assert from "node:assert/strict";
import { memoryStore } from "@/_store/store.domain.ts";
import { withDocument } from "@/testing/dom.ts";
import type { Book, ProgressEntry } from "@/types/content.domain";

const langs = [{ lang: "en", label: "English" }];
const book: Book = {
  label: "Book",
  slug: "book",
  cover: false,
  backdrop: false,
  default_rendition: "text",
  renditions: [{ kind: "text", label: "Read", default_lang: "en", langs }],
  default_lang: "en",
  langs,
  manifest: true,
  created_at: 0,
  updated_at: 0,
};
const ONE = "book/one.md";
const TWO = "book/two.md";
/** What the page can scroll: 5000 px of text in a window of 1000. */
const RANGE = 4000;
const ELSEWHERE = 0.5;

const turn = globalThis.setImmediate;
/** Timers and `Date.now` that only `advance` moves. */
function handClock(): { advance: (ms: number) => Promise<void>; restore: () => void } {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout, now: Date.now };
  const due = new Map<number, { at: number; run: () => void }>();
  let now = real.now();
  let last = 0;
  const set = (run: () => void, ms = 0): number => {
    due.set(++last, { at: now + ms, run });
    return last;
  };
  Reflect.set(globalThis, "setTimeout", set);
  Reflect.set(globalThis, "clearTimeout", (id: number) => void due.delete(id));
  Date.now = () => now;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => void turn(resolve));
  };
  return {
    advance: async (ms) => {
      const end = now + ms;
      await settle();
      for (;;) {
        const next = [...due].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        due.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].run();
        await settle();
      }
      now = end;
    },
    restore: () => {
      Reflect.set(globalThis, "setTimeout", real.set);
      Reflect.set(globalThis, "clearTimeout", real.clear);
      Date.now = real.now;
    },
  };
}

interface World {
  readonly advance: (ms: number) => Promise<void>;
  readonly scroller: HTMLElement;
  /** The chapter on the page, or null. */
  readonly text: () => string | null;
  /** The reader scrolls. It is saved once the scroll has settled. */
  readonly scrollTo: (top: number) => void;
  readonly goTo: (path: string) => void;
  /** What this device keeps, and what it has sent or will send. */
  readonly kept: () => Record<string, number>;
  readonly sent: () => Record<string, number>;
  readonly savedScroll: (path: string) => number | undefined;
  /** Tap TWO: the book on the shelf, or its row in Contents. */
  readonly tap: () => void;
  /** Another device reads TWO now. */
  readonly readElsewhere: (scroll: number) => void;
  readonly setOnline: (online: boolean) => void;
  /** Requests for positions, and when the last sent one was read. */
  readonly asked: () => number;
  readonly sentAt: () => number;
}

/** Open TWO by its address, or stay where `tapped` is. Its position is `answerMs` away. */
function opening(
  { answerMs, fails = false, own, copy, at = Date.now() - 60_000, tapped }: {
    readonly answerMs: number;
    readonly fails?: boolean;
    /** This device's own position. */
    readonly own?: number;
    /** The position in the replica's older copy of the server's rows. */
    readonly copy?: number;
    readonly at?: number;
    readonly tapped?: "shelf" | "contents";
  },
  run: (world: World) => Promise<void>,
): Promise<void> {
  return withDocument(async () => {
    const { createReaderNavigation } = await import("./navigation.ts");
    const { createReadingProgress } = await import("./progress.ts");
    const { createArticleHost } = await import("./article-host.ts");
    const { resetServerReachability } = await import("@/serverReachability.ts");
    const { cacheReplicaMetadata, enableReplica, resetReplica } = await import(
      "@/replica/mod.ts"
    );
    const { installMemoryIndexedDB } = await import("@/replica/testing/memory-idb.ts");
    const realIdb = Reflect.get(globalThis, "indexedDB") as unknown;
    installMemoryIndexedDB();
    enableReplica();
    await resetReplica();
    if (copy !== undefined) {
      await cacheReplicaMetadata("/api/progress?book=book", [
        { path: TWO, scroll: copy, updated_at: at - 60_000 },
      ]);
    }
    resetServerReachability();
    localStorage.clear();
    const { closeSyncQueue, restoreQueueFromDatabase, startSyncQueue } = await import("@/syncQueue.ts");
    closeSyncQueue();
    startSyncQueue();
    await restoreQueueFromDatabase();
    if (own !== undefined) {
      localStorage.setItem(
        "lv-reading-positions",
        JSON.stringify([{ path: TWO, scroll: own, updated_at: Date.now() - 1000 }]),
      );
    }
    const start = tapped === "shelf" ? "#" : `#${encodeURIComponent(tapped ? ONE : TWO)}&lang=en`;
    window.history.replaceState(null, "", start);
    const clock = handClock();
    const realFetch = globalThis.fetch;
    const sent: Record<string, number> = {};
    let sentAt = 0;
    let asked = 0;
    let online = true;
    const rows: ProgressEntry[] = [{ path: TWO, scroll: ELSEWHERE, updated_at: at }];
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost/");
      if (url.pathname === "/api/progress" && !online) throw new TypeError("network");
      if (init?.method === "PUT") {
        assert.equal(url.pathname, "/api/progress", String(init.body));
        const { path, scroll, ts } = JSON.parse(String(init.body)) as ProgressEntry & { ts: number };
        sent[path] = scroll;
        sentAt = ts;
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/api/progress") {
        asked += 1;
        await new Promise<void>((resolve, reject) => {
          setTimeout(resolve, answerMs);
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
        if (fails) throw new TypeError("network");
        return Response.json(rows);
      }
      if (url.pathname !== "/api/file") return new Response(null, { status: 404 });
      const path = url.searchParams.get("path");
      return Response.json({ path, lang: "en", file_type: "markdown", content: `<p>${path}</p>` });
    }, { preconnect: () => undefined });

    const progress = createReadingProgress();
    const books = memoryStore<Book[]>([]);
    const navigation = createReaderNavigation({
      catalog: {
        books,
        recent: memoryStore<readonly ProgressEntry[]>([{ path: TWO, scroll: 0, updated_at: 0 }]),
        loadSpine: () => Promise.resolve([]),
        putSpine: () => undefined,
      },
      prefs: { of: () => undefined, save: () => undefined, load: () => undefined },
      progress,
      offline: memoryStore(false),
      noAudiobook: () => undefined,
    });
    const host = createArticleHost({
      savedScroll: progress.savedScroll,
      watchPosition: (path, onArrive) => progress.watchPosition(path, onArrive),
      saveScroll: progress.save,
      openChapter: () => undefined,
      readAlong: { attach: () => () => undefined, following: memoryStore(false) },
    });
    const scroller = document.body.appendChild(document.createElement("div"));
    Object.defineProperty(scroller, "scrollHeight", { value: RANGE + 1000 });
    Object.defineProperty(scroller, "clientHeight", { value: 1000 });
    // As the page does: mounted while there is a text, again when either changes.
    let mounted = "";
    let detach = (): void => undefined;
    const render = (): void => {
      const path = navigation.chapter.get().owner?.path ?? null;
      const { content } = navigation.chapter.get();
      const next = path === null || content === null ? "" : `${path} ${content}`;
      if (next === mounted) return;
      mounted = next;
      detach();
      detach = (): void => undefined;
      if (path === null || content === null) return;
      detach = host.mount({ html: content, fences: [], path, edition: { lang: "en", rendition: "text" }, narrated: false })(scroller) ?? detach;
    };
    const stops = [
      progress.start(),
      navigation.location.subscribe(render),
      navigation.chapter.subscribe(render),
      navigation.start({ uiLanguage: () => "en" }),
    ];
    try {
      books.set([book]);
      await run({
        advance: clock.advance,
        scroller,
        text: () => navigation.chapter.get().content,
        scrollTo: (top) => {
          window.dispatchEvent(new Event("touchmove"));
          scroller.scrollTop = top;
          scroller.dispatchEvent(new Event("scroll"));
        },
        goTo: (path) => navigation.openChapter(path, "contents"),
        kept: () =>
          Object.fromEntries(
            (JSON.parse(localStorage.getItem("lv-reading-positions") ?? "[]") as ProgressEntry[])
              .map((row) => [row.path, row.scroll]),
          ),
        sent: () => sent,
        savedScroll: progress.savedScroll,
        tap: () =>
          tapped === "shelf" ? navigation.enterBook("book") : navigation.openChapter(TWO, "contents"),
        readElsewhere: (scroll) => {
          rows[0] = { path: TWO, scroll, updated_at: Date.now() };
        },
        setOnline: (next) => {
          online = next;
        },
        asked: () => asked,
        sentAt: () => sentAt,
      });
    } finally {
      for (const stop of stops) stop();
      detach();
      await clock.advance(20_000);
      clock.restore();
      globalThis.fetch = realFetch;
      await resetReplica();
      Reflect.set(globalThis, "indexedDB", realIdb);
      resetServerReachability();
    }
  });
}

/** For a server that takes 3 s and one that takes 10 s. */
async function whenSlow(run: (answerMs: number) => Promise<void>): Promise<void> {
  const failed: unknown[] = [];
  for (const answerMs of [3_000, 10_000]) {
    await run(answerMs).catch((e: unknown) =>
      failed.push(new Error(`with an answer after ${answerMs} ms`, { cause: e }))
    );
  }
  if (failed.length > 0) throw new AggregateError(failed, failed.map(String).join("; "));
}

test("opening a chapter writes no position while the server's comes late", () =>
  whenSlow((answerMs) => opening({ answerMs }, async ({ advance, text, goTo, scroller, kept, sent, savedScroll }) => {
    await advance(1_250);
    assert.equal(text(), `<p>${TWO}</p>`, "the chapter waits for no position");
    await advance(1_000);
    // Its own scroll to the top, or a redraw on return from the background.
    scroller.dispatchEvent(new Event("scroll"));
    await advance(200);
    assert.deepEqual(kept(), {});
    goTo(ONE);
    await advance(answerMs + 2_000);
    assert.deepEqual(kept(), {});
    assert.deepEqual(sent(), {});
    assert.equal(savedScroll(TWO), ELSEWHERE);
    goTo(TWO);
    await advance(1_000);
    assert.equal(scroller.scrollTop, ELSEWHERE * RANGE);
  })));

test("a position that comes late is restored when the reader has not moved", () =>
  whenSlow((answerMs) => opening({ answerMs }, async ({ advance, scroller, kept, sent }) => {
    await advance(answerMs - 100);
    assert.equal(scroller.scrollTop, 0);
    await advance(200);
    assert.equal(scroller.scrollTop, ELSEWHERE * RANGE);
    await advance(3_000);
    assert.deepEqual([kept(), sent()], [{}, {}], "restoring is not reading");
  })));

test("a position that comes late replaces the one of an older local copy", () =>
  whenSlow((answerMs) => opening({ answerMs, copy: 0.1 }, async ({ advance, scroller, kept, sent }) => {
    await advance(answerMs - 100);
    assert.equal(scroller.scrollTop, 400);
    await advance(1_000);
    assert.equal(scroller.scrollTop, ELSEWHERE * RANGE);
    assert.deepEqual([kept(), sent()], [{}, {}]);
  })));

test("a position that comes late does not move a reader who has read on", () =>
  whenSlow((answerMs) => opening({ answerMs }, async ({ advance, scroller, scrollTo, goTo, kept, sent, savedScroll }) => {
    // At once, while the page still settles.
    await advance(1_300);
    scrollTo(400);
    await advance(answerMs + 2_000);
    assert.equal(scroller.scrollTop, 400);
    goTo(ONE);
    await advance(1_000);
    assert.deepEqual(kept(), { [TWO]: 0.1 }, "the newer reading is kept");
    assert.deepEqual(sent(), { [TWO]: 0.1 });
    assert.equal(savedScroll(TWO), 0.1);
  })));

test("a position that comes between a gesture and its scroll does not undo it", () =>
  opening({ answerMs: 3_000 }, async ({ advance, scroller, scrollTo, kept }) => {
    await advance(2_980);
    window.dispatchEvent(new Event("wheel"));
    await advance(40);
    assert.equal(scroller.scrollTop, 0);
    scrollTo(400);
    await advance(2_000);
    assert.equal(scroller.scrollTop, 400);
    assert.deepEqual(kept(), { [TWO]: 0.1 });
  }));

test("a tap that scrolls nothing only delays the position", () =>
  opening({ answerMs: 3_000 }, async ({ advance, scroller }) => {
    await advance(2_980);
    window.dispatchEvent(new Event("pointerdown"));
    await advance(400);
    assert.equal(scroller.scrollTop, ELSEWHERE * RANGE);
  }));

test("a request that fails late leaves the first scroll to be saved", () =>
  whenSlow((answerMs) => opening({ answerMs, fails: true }, async ({ advance, scrollTo, scroller, kept, sent }) => {
    await advance(answerMs + 1_000);
    assert.deepEqual(kept(), {});
    scrollTo(800);
    await advance(1_000);
    assert.deepEqual(kept(), { [TWO]: 0.2 });
    assert.deepEqual(sent(), { [TWO]: 0.2 });
    assert.equal(scroller.scrollTop, 800);
  })));

test("a newer position from another device wins without moving the reader", () =>
  opening(
    { answerMs: 3_000, at: Date.now() + 60_000 },
    async ({ advance, scroller, scrollTo, goTo, savedScroll }) => {
      await advance(2_500);
      scrollTo(400);
      await advance(3_000);
      assert.equal(scroller.scrollTop, 400);
      goTo(ONE);
      await advance(1_000);
      assert.equal(savedScroll(TWO), ELSEWHERE, "leaving is not reading either");
    },
  ));

test("scrolling the previous text is not a position in the next chapter", () =>
  opening({ answerMs: 0 }, async ({ advance, goTo, scrollTo, scroller, kept }) => {
    await advance(1_000);
    goTo(ONE);
    scrollTo(3_000);
    assert.deepEqual(kept(), {});
    await advance(1_000);
    assert.equal(scroller.scrollTop, 0);
    assert.deepEqual(kept(), { [TWO]: 0.75 });
  }));

test("this device's own position is restored at once and stays", () =>
  opening({ answerMs: 10_000, own: 0.25 }, async ({ advance, scroller, kept }) => {
    await advance(1_250);
    assert.equal(scroller.scrollTop, 1000);
    await advance(12_000);
    assert.equal(scroller.scrollTop, 1000);
    assert.deepEqual(kept(), { [TWO]: 0.25 });
  }));

/** From the shelf, and from Contents with another chapter open. */
async function whenTapped(run: (tapped: "shelf" | "contents") => Promise<void>): Promise<void> {
  for (const tapped of ["shelf", "contents"] as const) await run(tapped);
}

test("a chapter opened by a tap goes to where another device has read on", () =>
  whenTapped(async (tapped) => {
    for (const own of [0.25, null]) {
      const known = own === null ? {} : { own };
      await opening({ answerMs: 500, tapped, ...known }, async (world) => {
        const { advance, scroller, tap, text, readElsewhere, kept, sent } = world;
        await advance(2_000);
        readElsewhere(0.75);
        const before = kept();
        tap();
        await advance(100);
        assert.equal(text(), `<p>${TWO}</p>`, "the chapter waits for no position");
        if (own !== null) assert.equal(scroller.scrollTop, own * RANGE);
        await advance(1_500);
        assert.equal(scroller.scrollTop, 0.75 * RANGE);
        assert.deepEqual([kept(), sent()], [before, {}], "opening is not reading");
      });
    }
  }));

test("a chapter opened by a tap stays where this device read last", () =>
  whenTapped((tapped) =>
    opening({ answerMs: 500, tapped, own: 0.25 }, async (world) => {
      const { advance, scroller, tap, kept, sent, asked } = world;
      await advance(2_000);
      const before = asked();
      tap();
      await advance(3_000);
      assert.ok(asked() > before);
      assert.equal(scroller.scrollTop, 0.25 * RANGE);
      assert.deepEqual([kept(), sent()], [{ [TWO]: 0.25 }, {}]);
    })
  ));

test("a slow answer to a tap neither moves the reader nor is overwritten by leaving", () =>
  whenTapped((tapped) =>
    whenSlow((answerMs) =>
      opening({ answerMs, tapped, own: 0.25 }, async (world) => {
        const { advance, scroller, scrollTo, tap, goTo, text, readElsewhere, sent } = world;
        await advance(12_000);
        tap();
        await advance(1_000);
        assert.equal(text(), `<p>${TWO}</p>`);
        scrollTo(400);
        await advance(1_000);
        readElsewhere(0.75);
        await advance(answerMs);
        assert.equal(scroller.scrollTop, 400);
        goTo(ONE);
        await advance(1_000);
        assert.deepEqual(sent(), { [TWO]: 0.1 });
        tap();
        await advance(500);
        assert.equal(scroller.scrollTop, 0.75 * RANGE, "the newer reading is kept");
      })
    )
  ));

test("a chapter opened by a tap offline keeps its position and syncs it later", () =>
  whenTapped((tapped) =>
    opening({ answerMs: 500, tapped, own: 0.25 }, async (world) => {
      const { advance, scroller, scrollTo, tap, goTo, text, setOnline, sent, sentAt } = world;
      const { flushSyncQueue } = await import("@/syncQueue.ts");
      await advance(2_000);
      setOnline(false);
      tap();
      await advance(1_000);
      assert.equal(text(), `<p>${TWO}</p>`);
      assert.equal(scroller.scrollTop, 0.25 * RANGE);
      const readAt = Date.now();
      scrollTo(400);
      await advance(60_000);
      assert.deepEqual(sent(), {});
      setOnline(true);
      await flushSyncQueue();
      assert.deepEqual(sent(), { [TWO]: 0.1 });
      assert.ok(sentAt() - readAt < 2_000, "sent with the time of reading");
      // Online again, the next opening asks.
      goTo(ONE);
      await advance(1_000);
      world.readElsewhere(0.75);
      tap();
      await advance(2_000);
      assert.equal(scroller.scrollTop, 0.75 * RANGE);
    })
  ));
