// The parts of the reader that talk to the server on their own, signed out.

import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "./testing/dom.ts";

const refused = (status: number): Response =>
  new Response(null, { status, headers: { "x-liveview-auth": "required" } });

/** A document whose only server is the one a test names. */
const inBrowser = (run: () => Promise<void>): Promise<void> =>
  withDocument(async () => {
    globalThis.fetch = (() =>
      Promise.resolve(new Response(null, { status: 404 }))) as unknown as typeof fetch;
    await run();
  });

/** Run with a server that answers `handler`; the real `fetch` comes back after. */
async function withServer(
  handler: (url: string) => Response,
  run: () => Promise<void>,
): Promise<void> {
  const real = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) =>
    Promise.resolve(handler(String(input)))) as unknown as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = real;
  }
}

test("a queued write outlives the session and is delivered with the next", () =>
  inBrowser(async () => {
    const { enqueueMutation, flushSyncQueue, hasPendingMutation, restoreQueueFromDatabase, startSyncQueue } =
      await import("./syncQueue.ts");
    startSyncQueue();
    await restoreQueueFromDatabase();
    for (const status of [401, 503]) {
      await withServer(() => refused(status), async () => {
        enqueueMutation("progress", "signed-out.md", "0.5");
        await flushSyncQueue();
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.ok(hasPendingMutation("progress", "signed-out.md"), String(status));
      });
    }
    await withServer(() => new Response(null, { status: 204 }), flushSyncQueue);
    assert.equal(hasPendingMutation("progress", "signed-out.md"), false);
  }));

test("the socket rests while signed out and connects again after signing in", () =>
  inBrowser(async () => {
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      onopen: (() => void) | null = null;
      onclose: ((event: { code: number }) => void) | null = null;
      constructor(readonly url: string, readonly protocols?: string[]) {
        sockets.push(this);
      }
      close(): void {
        this.onclose?.({ code: 1000 });
      }
    }
    Reflect.set(globalThis, "WebSocket", FakeSocket);
    const { openLiveUpdates } = await import("./sync/live-updates.ts");
    const { checkSession, resetSession, sessionState } = await import("./session.ts");
    const { connectionStore } = await import("./connectionStore.ts");
    const says = (signedIn: boolean) => () =>
      Response.json({ signed_in: signedIn, ends_at: null, public_origin: "https://reader.example" });
    resetSession();
    const banner = connectionStore.banner.get();
    let stop = (): void => undefined;
    await withServer(says(true), async () => {
      await checkSession();
      stop = openLiveUpdates({ onContentUpdate: () => undefined, onTreeUpdate: () => undefined });
      sockets[0]?.onopen?.();
    });
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0]?.protocols, undefined);

    await withServer(says(false), async () => {
      sockets[0]?.onclose?.({ code: 4401 });
      assert.deepEqual(sessionState.get(), { status: "signed-out", problem: "ended" });
      await checkSession();
    });
    assert.equal(sockets.length, 1);
    assert.equal(connectionStore.banner.get(), banner);

    await withServer(says(true), checkSession);
    assert.equal(sockets.length, 2);
    stop();
    resetSession();
  }));

test("a tab that opened signed out catches up when another signs it in", () =>
  inBrowser(async () => {
    const { noteSessionRequired, resetSession } = await import("./session.ts");
    const { takeStaleRead } = await import("./serverReachability.ts");
    takeStaleRead();
    noteSessionRequired();
    assert.equal(takeStaleRead(), true);
    resetSession();
  }));

test("the app's images and files arrive with its session", () =>
  inBrowser(async () => {
    const { createChapterImages, wireFigures } = await import("./reader/figures.ts");
    const { setSessionToken } = await import("./session-token.ts");
    const { recoverCoverImage } = await import("./native-sync.ts");
    const asked: string[] = [];
    let blobs = 0;
    const revoked: string[] = [];
    URL.createObjectURL = () => `blob:reader/${++blobs}`;
    URL.revokeObjectURL = (url) => void revoked.push(url);
    setSessionToken("t", "https://reader.example");
    await withServer((url) => {
      asked.push(url);
      return new Response("image");
    }, async () => {
      const body = document.createElement("div");
      body.innerHTML = '<p><img src="map.png" alt="Map"></p>';
      const images = createChapterImages();
      const { gallery } = wireFigures(body, "book/chapter.md", images, () => undefined);
      await new Promise((resolve) => setTimeout(resolve, 5));
      assert.deepEqual(asked, ["/api/raw?path=book%2Fmap.png"]);
      assert.equal(gallery[0]?.src, "blob:reader/1");
      images.dispose();
      assert.deepEqual(revoked, ["blob:reader/1"]);

      const cover = document.createElement("img");
      assert.equal(recoverCoverImage(cover, "book"), true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(cover.src, "blob:reader/2");
      assert.equal(asked[1], "/api/cover?book=book");
    });
    setSessionToken(null, null);
  }));

test("a redrawn chapter keeps the images it has, and gives them up when it closes", () =>
  inBrowser(async () => {
    const { createArticleHost } = await import("./reader/article-host.ts");
    const { memoryStore } = await import("./_store/store.domain.ts");
    const { setSessionToken } = await import("./session-token.ts");
    const asked: string[] = [];
    let blobs = 0;
    const revoked: string[] = [];
    URL.createObjectURL = () => `blob:reader/${++blobs}`;
    URL.revokeObjectURL = (url) => void revoked.push(url);
    const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
    const redraw = async (): Promise<void> => {
      window.dispatchEvent(new Event("resize"));
      await wait(40);
    };
    const host = createArticleHost({
      savedScroll: () => 0,
      watchPosition: () => () => undefined,
      saveScroll: () => undefined,
      openChapter: () => undefined,
      readAlong: { attach: () => () => undefined, following: memoryStore(false) },
    });
    setSessionToken("t", "https://reader.example");
    let answer = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(String(input));
      await held;
      return new Response("image");
    }) as unknown as typeof fetch;
    try {
      const scroller = document.body.appendChild(document.createElement("div"));
      scroller.innerHTML = '<div class="markdown-body"><img src="map.png#only-light"></div>';
      const img = scroller.querySelector("img");
      const close = host.mount({ html: "a", fences: [], path: "book/a.md", edition: { lang: "en", rendition: "text" }, narrated: false })(
        scroller,
      );
      await redraw(); // while the image loads
      answer();
      await wait(5);
      assert.equal(img?.getAttribute("src"), "blob:reader/1#only-light");
      await redraw(); // while it is on the page
      assert.equal(img?.getAttribute("src"), "blob:reader/1#only-light");
      assert.equal(host.figures.get()[0]?.src, "blob:reader/1#only-light");
      assert.equal(asked.length, 1);
      assert.deepEqual(revoked, []);
      close?.();
      await wait(5);
      assert.deepEqual(revoked, ["blob:reader/1"]);
    } finally {
      globalThis.fetch = real;
      setSessionToken(null, null);
    }
  }));

test("a refusal is never taken for the library", () =>
  inBrowser(async () => {
    const { createReaderCatalog } = await import("./reader/catalog.ts");
    const catalog = createReaderCatalog({ loadRecent: () => Promise.resolve([]) });
    await withServer(() =>
      Response.json({ error: "sign in" }, { status: 401, headers: { "x-liveview-auth": "required" } }),
      async () => {
        await catalog.load().catch(() => undefined);
        await catalog.refresh();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    assert.deepEqual(catalog.books.get(), []);
    assert.deepEqual(catalog.textForest.get(), []);
    assert.deepEqual(catalog.audioForest.get(), []);
  }));
