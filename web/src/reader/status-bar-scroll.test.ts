// A tap on the status bar, as the native shell reports it, on pages whose layout
// the test makes up: happy-dom has none.

import { test } from "bun:test";
import assert from "node:assert/strict";
import { memoryStore } from "@/_store/store.domain.ts";
import { withDocument } from "@/testing/dom.ts";

interface Page {
  /** A page of 5000 px in a window of 1000, scrolled to 2000. */
  readonly scroller: (parent?: Element) => HTMLElement;
  /** What a person sees in the middle of the screen. */
  readonly look: (at: Element) => void;
  readonly tap: () => void;
  readonly behaviors: (ScrollBehavior | undefined)[];
}

const withPage = (run: (page: Page) => Promise<void> | void): Promise<void> =>
  withDocument(async () => {
    // Each test's first tap comes long after the last one of the test before.
    const clock = performance.now.bind(performance);
    const later = (skipped += 10_000);
    performance.now = () => clock() + later;
    const { listenForStatusBarTap } = await import("./status-bar-scroll.ts");
    const stop = listenForStatusBarTap();
    const behaviors: Page["behaviors"][number][] = [];
    let front: Element = document.body;
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => front });
    try {
      await run({
        scroller: (parent = document.body) => {
          const el = parent.appendChild(document.createElement("div"));
          el.style.overflowY = "auto";
          Object.defineProperty(el, "scrollHeight", { value: 5000 });
          Object.defineProperty(el, "clientHeight", { value: 1000 });
          el.scrollTo = ((to: ScrollToOptions) => {
            behaviors.push(to.behavior);
            el.scrollTop = to.top ?? 0;
          }) as typeof el.scrollTo;
          el.scrollTop = 2000;
          return el;
        },
        look: (at) => {
          front = at;
        },
        tap: () => void window.dispatchEvent(new Event("lv-status-bar-tap")),
        behaviors,
      });
    } finally {
      stop();
      performance.now = clock;
    }
  });
let skipped = 0;

test("a tap on the status bar scrolls the page in front to its top, and no other", () =>
  withPage(({ scroller, look, tap, behaviors }) => {
    const shelf = scroller();
    const page = scroller();
    // A box that scrolls by itself inside of the page is not the page.
    const block = scroller(page);
    look(block.appendChild(document.createElement("p")));
    tap();
    assert.deepEqual([shelf.scrollTop, page.scrollTop, block.scrollTop], [2000, 0, 2000]);
    assert.deepEqual(behaviors, ["smooth"]);
  }));

test("a tap that the strip and the native shell both report scrolls once", () =>
  withPage(async ({ scroller, look, tap, behaviors }) => {
    const { statusBarTap } = await import("./status-bar-scroll.ts");
    const strip = document.body.appendChild(document.createElement("div"));
    const detach = statusBarTap(strip);
    const page = scroller();
    look(page);
    for (const type of ["pointerdown", "pointerup"]) {
      strip.dispatchEvent(new PointerEvent(type, { clientX: 100, clientY: 10 }));
    }
    assert.equal(page.scrollTop, 0);
    page.scrollTop = 1500; // on its way
    tap();
    assert.equal(behaviors.length, 1);
    detach?.();
  }));

test("a page behind a sheet or a dialog stays where it is", () =>
  withPage(async ({ scroller, look, tap }) => {
    const { markDetentSheetOpen } = await import("@/shell/detent-sheet-open.ts");
    const page = scroller();
    look(page);
    const { close } = markDetentSheetOpen();
    tap();
    close();
    assert.equal(page.scrollTop, 2000);
  }));

test("the content of a dialog stays where it is", () =>
  withPage(({ scroller, look, tap }) => {
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    const content = scroller(dialog);
    look(content);
    tap();
    assert.equal(content.scrollTop, 2000);
  }));

test("a page at its top, or one that does not scroll, hears nothing of a tap", () =>
  withPage(({ scroller, look, tap, behaviors }) => {
    const page = scroller();
    page.scrollTop = 0;
    let gestures = 0;
    window.addEventListener("wheel", () => void gestures++);
    look(page);
    tap();
    look(document.body.appendChild(document.createElement("div")));
    tap();
    assert.equal(gestures, 0);
    assert.deepEqual(behaviors, []);
  }));

test("with reduced motion the page is at its top at once", () =>
  withPage(({ scroller, look, tap, behaviors }) => {
    const real = window.matchMedia;
    window.matchMedia = ((query: string) =>
      ({ matches: query.includes("reduce") })) as typeof window.matchMedia;
    look(scroller());
    tap();
    window.matchMedia = real;
    assert.deepEqual(behaviors, ["instant"]);
  }));

test("the new position is saved as the reader's own", () =>
  withPage(async ({ scroller, look, tap }) => {
    const { createArticleHost } = await import("./article-host.ts");
    const saved: number[] = [];
    const host = createArticleHost({
      savedScroll: () => 0.5,
      watchPosition: () => () => undefined,
      saveScroll: (_path, ratio) => void saved.push(ratio),
      openChapter: () => undefined,
      readAlong: { attach: () => () => undefined, following: memoryStore(false) },
    });
    const page = scroller();
    const detach = host.mount({ html: "<p>text</p>", fences: [], path: "book/a.md", edition: { lang: "en", rendition: "text" }, narrated: false })(page);
    assert.equal(page.scrollTop, 2000);
    look(page);
    // While the saved position is still being restored.
    await new Promise((resolve) => setTimeout(resolve, 20));
    tap();
    page.dispatchEvent(new Event("scroll"));
    page.dispatchEvent(new Event("scrollend"));
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal(page.scrollTop, 0, "the old position came back");
    assert.deepEqual(saved, [0]);
    detach?.();
  }));

test("read-along that follows the voice lets the page go", () =>
  withPage(async ({ scroller, look, tap }) => {
    const { createReadAlong } = await import("./read-along.ts");
    const { fetch } = globalThis;
    globalThis.fetch = Object.assign(async () => new Response(null, { status: 404 }), { preconnect: () => undefined });
    const readAlong = createReadAlong({ seekToSentence: () => undefined, buzz: () => undefined });
    const page = scroller();
    const detach = readAlong.attach(page);
    readAlong.narrate({
      path: "book/a.md",
      nowPlaying: {
        bookSlug: "book",
        bookLabel: "Book",
        cover: false,
        chapterPath: "book/a.md",
        chapterLabel: "A",
        lang: "en",
        rendition: "text",
      },
      playing: true,
      engineIdx: 3,
      currentTime: 4,
    });
    assert.equal(readAlong.following.get(), true);
    look(page);
    tap();
    assert.equal(readAlong.following.get(), false);
    assert.equal(page.scrollTop, 0);
    detach();
    globalThis.fetch = fetch;
  }));
