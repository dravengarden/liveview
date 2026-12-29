// Links to a section of another chapter: the article host, navigation and the
// replica together, on a device whose books are downloaded and whose network is
// gone.

import { test } from "bun:test";
import assert from "node:assert/strict";
import { memoryStore } from "@/_store/store.domain.ts";
import { startDevice } from "@/replica/testing/device.ts";
import { bookFiles, withLists } from "@/replica/testing/library.ts";
import { withDocument } from "@/testing/dom.ts";
import type { Book, ProgressEntry } from "@/types/content.domain";

const langs = [{ lang: "en", label: "English" }];
const harbour: Book = {
  label: "Harbour",
  slug: "harbour",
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
const heading = (id: string): string => `<h2><a class="anchor" id="${id}"></a>${id}</h2>`;
const TWO = `${heading("high-tide")}${heading("低潮")}`;
const CHAPTERS = {
  "01.md": {
    text: `<a href="02.md#high-tide">1</a><a href="02.md#%E4%BD%8E%E6%BD%AE">2</a>` +
      `<a href="02.md#gone">3</a><a href="02.md">4</a><a href="01.md#here">5</a>${heading("here")}`,
  },
  "02.md": { text: TWO },
};
/** Where each heading is, in a page that can scroll 4000 px. */
const TOPS: Readonly<Record<string, number>> = { "high-tide": 1000, "低潮": 3000, here: 500 };
const SAVED = 0.6;

interface World {
  readonly scroller: HTMLElement;
  readonly path: () => string | null;
  /** Tap the link with this text, and wait until its chapter is on the page. */
  readonly tap: (link: string) => Promise<void>;
  readonly settle: () => Promise<void>;
  /** The diagrams above are drawn: everything moves down. */
  readonly grow: (px: number) => Promise<void>;
  readonly scrollTo: (top: number) => Promise<void>;
  /** The server's position for the chapter on the page arrives. */
  readonly positionArrives: () => void;
  readonly push: (html: string) => Promise<void>;
  readonly saved: () => readonly number[];
}

function offline(run: (world: World) => Promise<void>): Promise<void> {
  return withDocument(async () => {
    const { createReaderNavigation } = await import("./navigation.ts");
    const { createArticleHost } = await import("./article-host.ts");
    // The test's server answers this thread only, so nothing may download in a worker.
    const realWorker = Reflect.get(globalThis, "Worker") as unknown;
    Reflect.set(globalThis, "Worker", undefined);
    const device = await startDevice();
    await device.fill("root-1", withLists("root-1", bookFiles("harbour", CHAPTERS)));
    device.server.cut = true;
    await device.relaunch();

    const navigation = createReaderNavigation({
      catalog: {
        books: memoryStore<Book[]>([harbour]),
        recent: memoryStore<readonly ProgressEntry[]>([]),
        loadSpine: () => Promise.resolve([]),
        putSpine: () => undefined,
      },
      prefs: { of: () => undefined, save: () => undefined, load: () => undefined },
      progress: { loadBook: () => Promise.resolve([]) },
      offline: memoryStore(true),
      noAudiobook: () => undefined,
    });
    const saved: number[] = [];
    let arrived = (): void => undefined;
    const host = createArticleHost({
      savedScroll: (path) => path === "harbour/02.md" ? SAVED : undefined,
      watchPosition: (_, onArrive) => {
        arrived = onArrive;
        return () => undefined;
      },
      saveScroll: (_, ratio) => void saved.push(ratio),
      openChapter: (path, section) => navigation.openChapter(path, "link", section),
      readAlong: { attach: () => () => undefined, following: memoryStore(false) },
    });

    const scroller = document.body.appendChild(document.createElement("div"));
    Object.defineProperty(scroller, "scrollHeight", { value: 5000 });
    Object.defineProperty(scroller, "clientHeight", { value: 1000 });
    let grown = 0;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scroller.scrollTop = (TOPS[this.id] ?? 0) + grown;
    };
    let mounted = "";
    let detach = (): void => undefined;
    const render = (): void => {
      const { path, lang, rendition, section } = navigation.chapter.get().owner ?? { path: null };
      const { content } = navigation.chapter.get();
      const next = path === null || content === null ? "" : `${path} ${content}`;
      if (next === mounted) return;
      mounted = next;
      detach();
      detach = (): void => undefined;
      if (path === null || content === null) return;
      const body = `<div class="markdown-body">${content}</div>`;
      if (scroller.innerHTML !== body) scroller.innerHTML = body;
      const mount = host.mount({
        html: content, fences: [], path, edition: { lang, rendition }, section, narrated: false,
      });
      detach = mount(scroller) ?? detach;
    };
    const stops = [navigation.location.subscribe(render), navigation.chapter.subscribe(render)];
    const settle = (ms = 30): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
    const shows = async (path: string, text: string): Promise<void> => {
      for (let i = 0; i < 200 && mounted !== `${path} ${text}`; i++) await settle(5);
      assert.equal(mounted, `${path} ${text}`);
    };
    try {
      navigation.openFile("harbour/01.md", "en", "text", "shelf");
      await shows("harbour/01.md", CHAPTERS["01.md"].text);
      await run({
        scroller,
        path: () => navigation.location.get().path,
        tap: async (link) => {
          const a = [...scroller.querySelectorAll("a")].find((el) => el.textContent === link);
          const other = !a?.getAttribute("href")?.startsWith("01.md");
          a?.click();
          if (other) await shows("harbour/02.md", TWO);
          else await settle();
        },
        settle: () => settle(800),
        grow: async (px) => {
          grown = px;
          window.dispatchEvent(new Event("resize"));
          await settle(60);
        },
        scrollTo: async (top) => {
          window.dispatchEvent(new Event("touchmove"));
          scroller.scrollTop = top;
          scroller.dispatchEvent(new Event("scroll"));
          await settle(220); // Saved once the scroll has settled.
        },
        positionArrives: () => arrived(),
        push: async (html) => {
          navigation.applyLive("harbour/02.md", "en", "markdown", html);
          await settle();
        },
        saved: () => saved,
      });
    } finally {
      for (const stop of stops) stop();
      detach();
      await settle();
      await device.close();
      Reflect.set(globalThis, "Worker", realWorker);
    }
  });
}

test("a link to a section opens a downloaded chapter there without a network", () =>
  offline(async ({ scroller, path, tap, settle, saved }) => {
    await tap("1");
    assert.equal(path(), "harbour/02.md");
    assert.equal(scroller.scrollTop, 1000);
    await settle();
    assert.equal(scroller.scrollTop, 1000);
    assert.equal(window.location.hash, "#harbour%2F02.md&lang=en");
    assert.deepEqual(saved(), [], "opening is not reading");
  }));

test("a link to a section with a Chinese name opens the chapter there", () =>
  offline(async ({ scroller, tap }) => {
    await tap("2");
    assert.equal(scroller.scrollTop, 3000);
  }));

test("a link without a section, or to one that is gone, opens where the reader left off", async () => {
  for (const link of ["3", "4"]) {
    await offline(async ({ scroller, tap }) => {
      await tap(link);
      assert.equal(scroller.scrollTop, SAVED * 4000);
    });
  }
});

test("a link to a section of its own chapter only scrolls", () =>
  offline(async ({ scroller, path, tap }) => {
    const entries = window.history.length;
    await tap("5");
    assert.equal(path(), "harbour/01.md");
    assert.equal(scroller.scrollTop, 500);
    assert.equal(window.history.length, entries);
  }));

test("the page stays at the section while the chapter settles, until the reader moves on", () =>
  offline(async ({ scroller, tap, settle, grow, scrollTo, positionArrives, push, saved }) => {
    await tap("1");
    await settle();
    positionArrives();
    assert.equal(scroller.scrollTop, 1000, "a saved position does not take the reader away");
    await grow(400);
    assert.equal(scroller.scrollTop, 1400, "a diagram was drawn above it");
    await settle();

    await scrollTo(2000);
    assert.deepEqual(saved(), [0.5]);
    await grow(800);
    assert.equal(scroller.scrollTop, 2000);
    await push(`${TWO}<p>New.</p>`);
    assert.equal(scroller.scrollTop, SAVED * 4000, "an update restores the position, not the section");
  }));
