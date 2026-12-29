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
    navigation.openChapter("book/never-downloaded.md", "link", "shore");
    await until(() => navigation.chapter.get().error === "offline", "the offline state");
    world.answer = chapter;
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    offline.set(false);
    await shows(world, "book/never-downloaded.md");
    assert.equal(navigation.chapter.get().owner?.section, "shore");
    assert.equal(navigation.chapter.get().error, null);
  }));

test("a chapter that failed opens by itself once the slow library is in use", () =>
  withReader(async (world) => {
    const { disableReplica, enableReplica } = await import("@/replica/mod.ts");
    const { navigation, books, offline } = world;
    books.set([book]);
    offline.set(true);
    disableReplica();
    try {
      world.answer = () => new Error("no network");
      // Not opened by another test, as above.
      navigation.openChapter("book/late-library.md", "link", "shore");
      await until(() => navigation.chapter.get().error !== null, "the failure");
      world.answer = chapter;
      enableReplica();
      await shows(world, "book/late-library.md");
      assert.equal(navigation.chapter.get().owner?.section, "shore");
      assert.equal(navigation.chapter.get().error, null);
    } finally {
      enableReplica();
    }
  }));

test("switching the edition keeps the page and remembers the choice", () =>
  withReader(async (world) => {
    const { navigation, books, saved } = world;
    books.set([book]);
    navigation.openFile("book/two.md", "zh", "text", "shelf");
    navigation.switchLang("en");
    assert.deepEqual(saved, [["book", { lang: "en" }]]);
    assert.equal(navigation.location.get().path, "book/two.md");
    assert.equal(window.location.hash, "#book%2Ftwo.md&lang=en");
    await shows(world, "book/two.md");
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

/** Every distinct page that a frame could show from now on: a text page with the
 *  body it has, an audio page by its path. */
function pagesOf({ navigation }: World): string[] {
  const pages: string[] = [];
  const look = (): void => {
    const { path, lang, rendition } = navigation.location.get();
    const body = rendition === "audio" ? "" : ` ${navigation.chapter.get().content ?? "loading"}`;
    const page = `${path} ${lang} ${rendition}${body}`;
    if (pages.at(-1) !== page) pages.push(page);
  };
  navigation.location.subscribe(look);
  navigation.chapter.subscribe(look);
  look();
  return pages;
}
/** Read a text chapter, then listen to another book. */
async function listenAfterReading(world: World): Promise<void> {
  world.books.set([book, talk, { ...book, slug: "third" }]);
  world.navigation.openFile("third/two.md", "en", "text", "shelf");
  await shows(world, "third/two.md");
  world.navigation.openAudiobook("talk", "talk/two.md", "shelf");
  await until(() => world.navigation.location.get().rendition === "audio", "the audiobook");
}
const NEXT_BOOK = ["talk/two.md zh audio", "book/two.md en text loading",
  "book/two.md en text <p>book/two.md</p>"];

test("a text chapter opened from an audiobook never shows the text read before it", () =>
  withReader(async (world) => {
    await listenAfterReading(world);
    const pages = pagesOf(world);
    world.navigation.openFile("book/two.md", "en", "text", "playing");
    await shows(world, "book/two.md");
    assert.deepEqual(pages, NEXT_BOOK);
  }));

test("Back from an audiobook keeps its page until the text chapter's own can show", () => {
  const order: string[] = [];
  return withReader(async (world) => {
    await listenAfterReading(world);
    const pages = pagesOf(world);
    order.length = 0;
    world.navigation.location.subscribe(() => order.push("shown"));
    window.history.replaceState(null, "", "#book%2Ftwo.md&lang=en");
    window.dispatchEvent(new Event("popstate"));
    // The narration reaches its next chapter in the meantime.
    world.navigation.followAudioChapter("talk/README.md");
    await shows(world, "book/two.md");
    assert.deepEqual(pages, NEXT_BOOK);
    assert.equal(window.location.hash, "#book%2Ftwo.md&lang=en");
    // The article restores its position when it appears.
    assert.deepEqual(order, ["position of book/two.md", "shown"]);
  }, {
    deps: {
      progress: {
        loadBook: async (_, path) => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          // Not that of the chapter read before, which was asked for as well.
          if (path === "book/two.md") order.push(`position of ${path}`);
          return [];
        },
      },
    },
  });
});

test("a server that does not answer for the position or the contents delays Back only briefly", () => {
  const never = new Promise<never>(() => undefined);
  return withReader(async (world) => {
    world.books.set([book]);
    window.history.replaceState(null, "", "#book%2Ftwo.md&lang=en");
    window.dispatchEvent(new Event("popstate"));
    const begun = Date.now();
    await shows(world, "book/two.md");
    assert.ok(Date.now() - begun < 2000);
  }, {
    deps: {
      progress: { loadBook: () => never },
      catalog: {
        books: memoryStore<Book[]>([book]),
        recent: memoryStore<readonly ProgressEntry[]>([]),
        loadSpine: () => never,
        putSpine: () => undefined,
      },
    },
  });
});

test("Back to an audiobook changes page and rendition together", () =>
  withReader(async (world) => {
    world.books.set([book, talk]);
    world.navigation.openFile("book/two.md", "en", "text", "shelf");
    await shows(world, "book/two.md");
    const pages = pagesOf(world);
    window.history.replaceState(null, "", "#talk%2Ftwo.md&lang=en&rendition=audio");
    window.dispatchEvent(new Event("popstate"));
    // Reading aloud moves on in the meantime.
    world.navigation.openFile("book/README.md", "en", "text", "engine");
    await until(() => world.navigation.location.get().rendition === "audio", "the audiobook");
    await settle();
    assert.deepEqual(pages, ["book/two.md en text <p>book/two.md</p>", "talk/two.md en audio"]);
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

test("Back owns navigation until a stored page replaces the narrated page", () =>
  withReader(async (world) => {
    const { navigation, books } = world;
    books.set([book]);
    navigation.enterBook("book");
    await shows(world, "book/README.md");
    const { adoptPathIndex, resetPathIndex } = await import("@/replica/path-index.ts");
    const { enableReplica, disableReplica, replicaUsable } = await import("@/replica/policy.ts");
    const enabled = replicaUsable();
    enableReplica();
    Object.assign(navigation.chapter.get(), { published: { hash: "old", lang: "en", outline: [] } });
    adoptPathIndex([{ path: "book/text/en/two.md#document", hash: "new", kind: "document", url: "", bytes: 1 }], "root");
    try {
      window.history.replaceState(null, "", "#book%2Ftwo.md&lang=en");
      window.dispatchEvent(new Event("popstate"));
      navigation.openFile("book/next.md", "en", "text", "engine");
      assert.equal(window.location.hash, "#book%2Ftwo.md&lang=en");
      await until(() => navigation.location.get().path === "book/two.md", "Back");
      navigation.openFile("book/next.md", "en", "text", "engine");
      assert.equal(navigation.location.get().path, "book/next.md");
      await shows(world, "book/next.md");
    } finally {
      resetPathIndex();
      if (!enabled) disableReplica();
    }
  }));

test("manual retry carries a failed link's section into the committed chapter", () =>
  withReader(async (world) => {
    const { navigation, books } = world;
    books.set([book]);
    world.answer = () => new Response(null, { status: 500 });
    navigation.openChapter("book/retry.md", "link", "shore");
    await until(() => navigation.chapter.get().error !== null, "the failed link");
    world.answer = chapter;
    navigation.retry();
    await shows(world, "book/retry.md");
    assert.equal(navigation.chapter.get().owner?.section, "shore");
  }));
