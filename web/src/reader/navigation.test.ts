import { test } from "bun:test";
import assert from "node:assert/strict";
import { memoryStore } from "@/_store/store.domain.ts";
import { withDocument } from "@/testing/dom.ts";
import type { Book, ProgressEntry, TreeNode } from "@/types/content.domain";
import type { NavigationDeps, ReaderNavigation } from "./navigation.ts";

const langs = [{ lang: "en", label: "English" }, { lang: "zh", label: "中文" }];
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
const talk: Book = {
  ...book,
  slug: "talk",
  renditions: [...book.renditions, { kind: "audio", label: "Listen", default_lang: "en", langs }],
};
const spine = (slug: string, ...files: string[]): TreeNode[] => [{
  name: slug,
  path: slug,
  is_dir: true,
  children: files.map((name) => ({ name, path: `${slug}/${name}`, is_dir: false, children: [] })),
}];

interface World {
  readonly navigation: ReaderNavigation;
  readonly books: ReturnType<typeof memoryStore<Book[]>>;
  readonly offline: ReturnType<typeof memoryStore<boolean>>;
  readonly requests: string[];
  readonly saved: [string, unknown][];
  readonly noAudiobook: { count: number };
  /** What the server answers; an error is a failed connection. */
  answer: (url: URL) => Response | Error;
}

const chapter = (url: URL): Response =>
  Response.json({
    path: url.searchParams.get("path"),
    lang: url.searchParams.get("lang"),
    file_type: "markdown",
    content: `<p>${url.searchParams.get("path")}</p>`,
  });
/** Wait for something the reader does on its own time (a load, a restore). */
async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!done()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
const shows = ({ navigation }: Pick<World, "navigation">, path: string): Promise<void> =>
  until(() => navigation.chapter.get().content === `<p>${path}</p>`, path);
/** Let work that should NOT happen show itself. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

function withReader(
  run: (world: World) => Promise<void>,
  { hash = "", deps = {}, before }: {
    readonly hash?: string;
    readonly deps?: Partial<NavigationDeps>;
    readonly before?: () => void;
  } = {},
): Promise<void> {
  return withDocument(async () => {
    before?.();
    if (hash) window.history.replaceState(null, "", hash);
    const { createReaderNavigation } = await import("./navigation.ts");
    const requests: string[] = [];
    const saved: [string, unknown][] = [];
    const noAudiobook = { count: 0 };
    const books = memoryStore<Book[]>([]);
    const offline = memoryStore(false);
    const realFetch = globalThis.fetch;
    const world: World = {
      navigation: createReaderNavigation({
        catalog: {
          books,
          recent: memoryStore<readonly ProgressEntry[]>([]),
          loadSpine: (slug) => Promise.resolve(spine(slug, "README.md", "two.md")),
          putSpine: () => undefined,
        },
        prefs: { of: () => undefined, save: (slug, patch) => void saved.push([slug, patch]), load: () => undefined },
        progress: { loadBook: () => Promise.resolve([]) },
        offline,
        noAudiobook: () => void noAudiobook.count++,
        ...deps,
      }),
      books,
      offline,
      requests,
      saved,
      noAudiobook,
      answer: chapter,
    };
    globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost/");
      if (url.pathname !== "/api/file") return new Response(null, { status: 404 });
      requests.push(`${url.searchParams.get("path")} ${url.searchParams.get("lang")}`);
      const response = world.answer(url);
      if (response instanceof Error) throw response;
      return response;
    }, { preconnect: () => undefined });
    const stop = world.navigation.start({ uiLanguage: () => "zh" });
    try {
      await run(world);
    } finally {
      stop();
      globalThis.fetch = realFetch;
    }
  });
}

test("opening a book shows its entry at once and loads the body behind it", () =>
  withReader(async ({ navigation, books, requests }) => {
    books.set([book]);
    navigation.enterBook("book");
    assert.deepEqual(navigation.location.get(), {
      path: "book/README.md",
      lang: "zh",
      rendition: "text",
    });
    assert.equal(navigation.chapter.get().content, null);
    assert.equal(window.location.hash, "#book%2FREADME.md&lang=zh");
    await shows({ navigation }, "book/README.md");
    assert.deepEqual(requests, ["book/README.md zh"]);
  }));

test("only the newest of two quick chapter taps is shown", () =>
  withReader(async (world) => {
    const { navigation, books } = world;
    books.set([book]);
    navigation.enterBook("book");
    navigation.openChapter("book/two.md", "contents");
    await shows(world, "book/two.md");
    await settle();
    assert.equal(navigation.location.get().path, "book/two.md");
    assert.equal(navigation.chapter.get().content, "<p>book/two.md</p>");
  }));

test("a deep link is restored once the books are known, and only once", () =>
  withReader(async ({ navigation, books, requests }) => {
    assert.equal(navigation.location.get().path, null);
    books.set([book]);
    await shows({ navigation }, "book/two.md");
    assert.deepEqual(navigation.location.get(), {
      path: "book/two.md",
      lang: "en",
      rendition: "text",
    });
    books.set([{ ...book }]);
    await settle();
    assert.deepEqual(requests, ["book/two.md en"]);
  }, { hash: "#book%2Ftwo.md&lang=en" }));

test("a relaunch without a link resumes the last chapter, and the shelf forgets it", () =>
  withReader(async ({ navigation, books }) => {
    books.set([book]);
    await shows({ navigation }, "book/two.md");
    assert.match(localStorage.getItem("lv-resume") ?? "", /two\.md/);
    navigation.backToLanding();
    await until(() => navigation.location.get().path === null, "the shelf");
    assert.equal(navigation.chapter.get().content, null);
    assert.equal(localStorage.getItem("lv-resume"), null);
    assert.equal(window.location.hash, "");
  }, {
    before: () =>
      localStorage.setItem("lv-resume", '{"path":"book/two.md","lang":"en","rendition":"text"}'),
  }));

test("a chapter that was offline opens by itself when the server answers again", () =>
  withReader(async (world) => {
    const { navigation, books, offline } = world;
    books.set([book]);
    offline.set(true);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    world.answer = () => new Error("offline");
    // No other test may open this one: the replica would answer from its copy.
    navigation.openFile("book/never-downloaded.md", "zh", "text", "shelf");
    await until(() => navigation.chapter.get().error === "offline", "the offline state");
    world.answer = chapter;
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    offline.set(false);
    await shows(world, "book/never-downloaded.md");
    assert.equal(navigation.chapter.get().error, null);
  }));

test("switching the edition keeps the page and remembers the choice", () =>
  withReader(async ({ navigation, books, saved }) => {
    books.set([book]);
    navigation.openFile("book/two.md", "zh", "text", "shelf");
    navigation.switchLang("en");
    assert.deepEqual(saved, [["book", { lang: "en" }]]);
    assert.equal(navigation.location.get().path, "book/two.md");
    assert.equal(window.location.hash, "#book%2Ftwo.md&lang=en");
  }));

test("listening moves the page without loading text, and says when there is no audiobook", () =>
  withReader(async ({ navigation, books, requests, noAudiobook }) => {
    books.set([book, talk]);
    navigation.openAudiobook("book", undefined, "shelf");
    assert.equal(noAudiobook.count, 1);
    assert.equal(navigation.location.get().path, null);

    navigation.openAudiobook("talk", "talk/two.md", "shelf");
    await until(() => navigation.location.get().path !== null, "the audiobook");
    assert.deepEqual(navigation.location.get(), {
      path: "talk/two.md",
      lang: "zh",
      rendition: "audio",
    });
    navigation.followAudioChapter("talk/README.md");
    assert.equal(window.location.hash, "#talk%2FREADME.md&lang=zh&rendition=audio");
    assert.deepEqual(requests, []);
  }));

test("a live push replaces only the chapter and edition on screen", () =>
  withReader(async ({ navigation, books }) => {
    books.set([book]);
    navigation.enterBook("book");
    await shows({ navigation }, "book/README.md");
    navigation.applyLive("book/two.md", "zh", "markdown", "other chapter");
    navigation.applyLive("book/README.md", "en", "markdown", "other edition");
    assert.equal(navigation.chapter.get().content, "<p>book/README.md</p>");
    navigation.applyLive("book/README.md", "zh", "markdown", "new");
    assert.equal(navigation.chapter.get().content, "new");
  }));

test("the native shell learns that the shelf has painted after a return", () =>
  withReader(async ({ navigation, books }) => {
    books.set([book]);
    navigation.enterBook("book");
    await shows({ navigation }, "book/README.md");
    const posted: string[] = [];
    Reflect.set(globalThis, "webkit", {
      messageHandlers: {
        lvNativeNav: { postMessage: ({ type }: { type: string }) => void posted.push(type) },
      },
    });
    // WebKit rejects a call whose receiver is another object, unlike happy-dom.
    const frame = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = function (this: unknown, callback) {
      if (this !== undefined && this !== globalThis && this !== window) {
        throw new TypeError(
          "Can only call Window.requestAnimationFrame on instances of Window",
        );
      }
      return Reflect.apply(frame, window, [callback]);
    };
    try {
      navigation.backToLanding();
      await until(() => posted.includes("ready"), "ready");
      assert.deepEqual(posted, ["pop", "ready"]);
    } finally {
      globalThis.requestAnimationFrame = frame;
      Reflect.deleteProperty(globalThis, "webkit");
    }
  }));
