import { test } from "bun:test";
import assert from "node:assert/strict";
import { mergeFixtures, valueFixture } from "@construct/core";
import { RegistryContext } from "@effect/atom-react";
import { Effect, Layer } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { memoryStore } from "@/_store/store.domain.ts";
import { English } from "@/i18n/i18n.fixtures.ts";
import { I18n } from "@/i18n/i18n.service.ts";
import type { UserLibrary } from "@/libraryOrganization.domain.ts";
import { NOTHING_SYNCING, rollUp } from "@/sync/narration.domain.ts";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
import type { Book, BookProgress, ProgressEntry, TreeNode } from "@/types/content.domain.ts";
import { AT_ROOT } from "./browse.domain.ts";
// Loaded here, before any document exists, so that the style engine does not
// keep the document of the first test that mounts something.
import { ShelfConnector } from "./library.connector.tsx";
import { HugeLibrary, libraryFixture, reading, title } from "./library.fixtures.ts";
import {
  books,
  browse,
  currentDirectory,
  openSheet,
  organize,
  results,
  searchText,
  shelfSort,
} from "./library.model.ts";
import {
  OrganizationRejected,
  Shelf,
  ShelfPreferences,
  UserOrganization,
} from "./library.service.ts";
import { shelfData } from "./shelf-data.ts";
import type { ShelfGroup, ShelfSort } from "./shelf.domain.ts";
import { shelfPreferences } from "./shelf-preferences.ts";

type Registry = ReturnType<typeof seededRegistry>;

interface ShelfState {
  readonly books: Book[];
  readonly progress: Record<string, BookProgress>;
  readonly generating: ReadonlySet<string>;
  readonly unavailableOffline: ReadonlySet<string> | undefined;
}

/** A shelf whose data a test replaces as a whole. */
function shelfStores() {
  const stores = {
    books: memoryStore<Book[]>([]),
    loaded: memoryStore(true),
    progress: memoryStore<Record<string, BookProgress>>({}),
    generating: memoryStore<ReadonlySet<string>>(new Set()),
    unavailableOffline: memoryStore<ReadonlySet<string> | undefined>(undefined),
  };
  return {
    ...stores,
    publish: (next: ShelfState): void => {
      stores.books.set(next.books);
      stores.progress.set(next.progress);
      stores.generating.set(next.generating);
      stores.unavailableOffline.set(next.unavailableOffline);
    },
  };
}

const IDLE = { generating: new Set<string>(), unavailableOffline: undefined };

/** English, counting how often each text is looked up. */
function countedEnglish() {
  const lookups = new Map<string, number>();
  const en = new Proxy<Record<string, string>>({}, {
    get: (_, key) => {
      lookups.set(String(key), (lookups.get(String(key)) ?? 0) + 1);
      return String(key);
    },
  });
  return {
    lookups,
    layer: valueFixture(I18n, {
      messages: { en, zh: {} },
      language: memoryStore<"en" | "zh">("en"),
      setLanguage: () => undefined,
    }),
  };
}

/** A keystroke as React sees it: the native value changes, then `input` fires. */
function type(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Audio-only, so that each render of a card looks up its audio label once. */
const catalog = (n: number, extra: object = {}) =>
  Array.from({ length: n }, (_, i) =>
    title(`t${i}`, `Title ${i}`, { author: "Author", ...extra }, ["audio"]));

/** happy-dom has no visual viewport. */
let viewport: EventTarget & { height: number; width: number; offsetTop: number };

/** The shelf over replaceable data, and how many cards rendered since last asked. */
async function mountShelf(run: (shelf: {
  readonly registry: Registry;
  readonly port: ReturnType<typeof shelfStores>;
  readonly host: HTMLElement;
  readonly act: typeof import("react").act;
  readonly flushSync: typeof import("react-dom").flushSync;
  readonly cardRenders: () => number;
  readonly settle: () => Promise<void>;
}) => Promise<void>, phone = false): Promise<void> {
  await withDocument(async () => {
    const { act } = await import("react");
    const { flushSync } = await import("react-dom");
    const { createRoot } = await import("react-dom/client");
    window.matchMedia = ((query: string) => ({
      matches: phone && query.includes("max-width:599"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
    })) as unknown as typeof window.matchMedia;

    window.requestAnimationFrame = (run) => window.setTimeout(() => run(0), 0) as unknown as number;
    window.cancelAnimationFrame = (id) => window.clearTimeout(id);

    viewport = Object.assign(new EventTarget(), { height: 874, width: 402, offsetTop: 0 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });

    const port = shelfStores();
    const { lookups, layer } = countedEnglish();
    const registry = seededRegistry(Layer.mergeAll(
      layer,
      Layer.succeed(Shelf, port),
      Layer.succeed(ShelfPreferences, {
        sort: memoryStore<ShelfSort>("name"),
        group: memoryStore<ShelfGroup>("none"),
        collapsedGroups: memoryStore<ReadonlySet<string>>(new Set()),
      }),
      Layer.succeed(UserOrganization, {
        library: memoryStore<UserLibrary | null>(null),
        canUndo: memoryStore(false),
        change: () => Effect.void,
        undo: Effect.void,
      }),
    ));
    const onOpen = (): void => undefined;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const app: ReactNode = (
      <RegistryContext.Provider value={registry}>
        <ShelfConnector onOpen={onOpen} navbarAtBottom settings={null} />
      </RegistryContext.Provider>
    );
    await act(async () => root.render(app));
    await run({
      registry,
      port,
      host,
      act,
      flushSync,
      cardRenders: () => {
        const n = lookups.get("landing.audiobookBadge") ?? 0;
        lookups.delete("landing.audiobookBadge");
        return n;
      },
      // One batch of rows mounts per pass.
      settle: async () => {
        for (let pass = 0; pass < 6; pass++) {
          await act(async () => new Promise((done) => setTimeout(done, 10)));
        }
      },
    });
    await act(async () => root.unmount());
  });
}

test("a long shelf mounts in batches, up to one page", () =>
  mountShelf(async ({ port, host, act, settle }) => {
    await act(async () => port.publish({ books: catalog(100), progress: {}, ...IDLE }));
    const cards = (): number => host.querySelectorAll("[data-lv-book]").length;
    assert.ok(cards() >= 8 && cards() <= 16, `${cards()} rows in the first commits`);
    await settle();
    assert.equal(cards(), 40);
  }));

test("an unchanged refresh renders no shelf card, a change to one title only its own", () =>
  mountShelf(async ({ port, act, cardRenders, settle }) => {
    const progress = { t1: { audio: reading("t1", "One", 0.2, 1) } };
    await act(async () => port.publish({ books: catalog(20), progress, ...IDLE }));
    await settle();
    // Every title once in the list, and t1 also under Continue.
    assert.equal(cardRenders(), 21);

    // A revalidation parses the same rows into new objects.
    await act(async () =>
      port.publish({
        books: catalog(20),
        progress: structuredClone(progress),
        generating: new Set(),
        unavailableOffline: undefined,
      })
    );
    assert.equal(cardRenders(), 0);

    await act(async () =>
      port.publish({
        books: catalog(20),
        progress: { ...progress, t5: { audio: reading("t5", "Five", 0.5, 0) } },
        ...IDLE,
      })
    );
    assert.equal(cardRenders(), 2, "t5 in the list and under Continue");

    await act(async () =>
      port.publish({
        books: catalog(20),
        progress: { ...progress, t5: { audio: reading("t5", "Five", 0.5, 0) } },
        ...IDLE,
        generating: new Set(["t9"]),
      })
    );
    assert.equal(cardRenders(), 1, "the title being narrated");
  }));

test("typing renders no shelf card in the keystroke, and each result once after it", () =>
  mountShelf(async ({ port, host, registry, act, flushSync, cardRenders, settle }) => {
    await act(async () => port.publish({ books: catalog(20), progress: {}, ...IDLE }));
    await settle();
    cardRenders();
    let duringKeystroke = -1;
    await act(async () => {
      flushSync(() => type(host.querySelector("input")!, "title 1"));
      duringKeystroke = cardRenders();
      assert.equal(registry.get(searchText), "title 1");
      assert.match(host.querySelector("h1")!.textContent!, /landing\.directories/);
    });
    assert.equal(duringKeystroke, 0);
    assert.match(host.querySelector("h1")!.textContent!, /landing\.searchResults/);
    const found = host.querySelectorAll("[data-lv-book]").length;
    assert.ok(found > 0 && found < 20);
    assert.ok(cardRenders() <= found);
  }));

test("opening a sheet or focusing the search renders no shelf card", () =>
  mountShelf(async ({ port, host, registry, act, cardRenders, settle }) => {
    await act(async () => port.publish({ books: catalog(20), progress: {}, ...IDLE }));
    await settle();
    cardRenders();
    await act(async () => registry.set(openSheet, "sort-filter"));
    await act(async () => host.querySelector("input")!.focus());
    assert.equal(host.querySelector("[data-lv-search-editing]")!.getAttribute("data-lv-search-editing"), "true");
    assert.equal(cardRenders(), 0);
  }, true));

/** Sizes of [layout, visual] viewport while a keyboard comes and goes. */
async function searchThrough(
  sizes: readonly (readonly [layout: number, visual: number, width?: number])[],
): Promise<boolean[]> {
  const focused: boolean[] = [];
  await mountShelf(async ({ port, host, act }) => {
    await act(async () => port.publish({ books: catalog(1), progress: {}, ...IDLE }));
    const input = host.querySelector<HTMLInputElement>("[data-lv-search-input]");
    assert.ok(input);
    await act(async () => input.focus());
    for (const [layout, visual, width = 402] of sizes) {
      Object.defineProperty(window, "innerHeight", { configurable: true, value: layout });
      Object.assign(viewport, { height: visual, width });
      await act(async () => void viewport.dispatchEvent(new Event("resize")));
      focused.push(document.activeElement === input);
    }
  }, true);
  return focused;
}

test("the search keeps its focus when the layout viewport follows the keyboard", async () => {
  // WKWebView shrinks the visual viewport first and innerHeight later.
  assert.deepEqual(await searchThrough([[874, 546], [546, 546]]), [true, true]);
  assert.deepEqual(await searchThrough([[874, 700], [874, 546], [546, 546]]), [true, true, true]);
  assert.deepEqual(await searchThrough([[546, 546]]), [true]);
  // Turning the device changes the height, but the keyboard stays.
  assert.deepEqual(
    await searchThrough([[402, 200, 874], [200, 200, 874], [546, 546, 402]]),
    [true, true, true],
  );
});

test("the search loses its focus once a keyboard that was open is gone", async () => {
  assert.deepEqual(await searchThrough([[874, 546], [874, 874]]), [true, false]);
  assert.deepEqual(await searchThrough([[874, 546], [546, 546], [874, 874]]), [true, true, false]);
});

test("each folder keeps its own scroll position", () =>
  mountShelf(async ({ port, host, act, settle }) => {
    const filed = catalog(60, { collection: "Deep" });
    await act(async () => port.publish({ books: [...filed, title("loose", "Loose")], progress: {}, ...IDLE }));
    await settle();
    const scroller = host.querySelector<HTMLElement>("[data-lv-scroller]")!;
    const scrollTo = (top: number) =>
      act(async () => {
        scroller.scrollTop = top;
        scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      });
    await scrollTo(30);
    await act(async () => host.querySelector<HTMLElement>("[data-lv-directory]")!.click());
    await settle();
    assert.equal(scroller.scrollTop, 0);
    assert.equal(host.querySelector("h1")!.textContent, "Deep");
    await scrollTo(900);
    await act(async () => host.querySelector<HTMLElement>("[data-lv-directory-back]")!.click());
    await settle();
    assert.equal(scroller.scrollTop, 30);
    await act(async () => host.querySelector<HTMLElement>("[data-lv-directory]")!.click());
    await settle();
    assert.equal(scroller.scrollTop, 900);
  }));

test("a refreshed catalog drops a selected folder and tag it no longer has, for good", () => {
  const port = shelfStores();
  const library = memoryStore<UserLibrary | null>(null);
  const registry = seededRegistry(Layer.mergeAll(
    English,
    Layer.succeed(Shelf, port),
    Layer.succeed(UserOrganization, {
      library,
      canUndo: memoryStore(false),
      change: () => Effect.void,
      undo: Effect.void,
    }),
  ));
  registry.mount(browse);
  const tagged = [title("a", "A", { collection: "One", tags: ["x"] })];
  port.publish({ books: tagged, progress: {}, ...IDLE });
  registry.set(browse, { ...AT_ROOT, directory: "One", tags: new Set(["x"]) });
  assert.equal(registry.get(currentDirectory)?.books.length, 1);

  // An outage that empties the catalog leaves the folder selected.
  port.publish({ books: [], progress: {}, ...IDLE });
  assert.equal(registry.get(browse).directory, "One");
  assert.equal(registry.get(browse).tags.size, 0);

  port.publish({ books: tagged, progress: {}, ...IDLE });
  assert.equal(registry.get(browse).tags.size, 0, "a dropped tag does not come back");
  library.set({ revision: 1, directories: [], placements: {} });
  assert.equal(registry.get(browse).directory, null);
});

test("a refused change reports the server's reason and clears on the next attempt", () => {
  let refuse = true;
  const registry = seededRegistry(Layer.succeed(UserOrganization, {
    library: memoryStore<UserLibrary | null>(null),
    canUndo: memoryStore(true),
    change: () =>
      Effect.suspend(() => refuse ? Effect.fail(new OrganizationRejected({ message: "taken" })) : Effect.void),
    undo: Effect.void,
  }));
  registry.mount(organize);
  registry.set(organize, [{ op: "delete", id: "x" }]);
  const refused = registry.get(organize);
  assert.ok(AsyncResult.isFailure(refused));
  assert.match(JSON.stringify(refused.cause), /taken/);
  refuse = false;
  registry.set(organize, "undo");
  assert.ok(AsyncResult.isSuccess(registry.get(organize)));
});

test("a search over the huge catalog ranks once and stays consistent with its folders", () => {
  const registry = seededRegistry(mergeFixtures(English, HugeLibrary));
  const all = registry.get(results(""));
  assert.equal(all.atRoot, true);
  assert.equal(all.visible.length, 2_000);
  assert.equal(all.listed.length, 500, "unfiled titles");
  const found = registry.get(results("volume 1999"));
  assert.equal(found.listed[0]?.book.slug, "volume-1999");
  assert.equal(registry.get(results("volume 1999")), found);
});

test("shelf preferences keep their stored formats and recover from corrupt values", () =>
  withDocument(async () => {
    localStorage.setItem("lv:shelf-sort", "name");
    localStorage.setItem("lv:shelf-group", "nonsense");
    localStorage.setItem("lv:shelf-collapsed", '["A",3,"B"]');
    const preferences = shelfPreferences();
    assert.equal(preferences.group.get(), "none");
    assert.deepEqual([...preferences.collapsedGroups.get()], ["A", "B"]);

    const registry = seededRegistry(Layer.succeed(ShelfPreferences, preferences));
    assert.equal(registry.get(shelfSort), "name");
    registry.set(shelfSort, "read");
    assert.equal(localStorage.getItem("lv:shelf-sort"), "read");
    preferences.collapsedGroups.set(new Set(["C"]));
    assert.equal(localStorage.getItem("lv:shelf-collapsed"), '["C"]');
    localStorage.setItem("lv:shelf-collapsed", "{");
    assert.equal(shelfPreferences().collapsedGroups.get().size, 0);
  }));

test("the shelf atoms follow the port they are served from", () => {
  const registry = seededRegistry(libraryFixture({ books: [title("a", "A")] }));
  assert.equal(registry.get(books).length, 1);
});

test("the shelf's data keeps its reference until something it is made from changes", () => {
  const book = title("a", "A");
  const chapter = (name: string): TreeNode => ({
    name,
    path: `a/${name}.md`,
    is_dir: false,
    children: [],
  });
  const sources = {
    books: memoryStore<Book[]>([book]),
    recent: memoryStore<readonly ProgressEntry[]>([]),
    textForest: memoryStore<TreeNode[]>([
      { name: "A", path: "a", is_dir: true, children: [chapter("1"), chapter("2")] },
    ]),
    loaded: memoryStore(true),
    audioForest: memoryStore<TreeNode[]>([]),
    language: memoryStore<"en" | "zh">("en"),
    narration: memoryStore(NOTHING_SYNCING),
    downloadedText: memoryStore<ReadonlySet<string> | null>(null),
  };
  const shelf = shelfData(sources);
  const seen: string[] = [];
  const stops = (["progress", "generating", "unavailableOffline"] as const).map((name) =>
    shelf[name].subscribe(() => seen.push(name))
  );
  assert.deepEqual(shelf.progress.get(), {});
  assert.equal(shelf.unavailableOffline.get(), undefined);

  sources.recent.set([{ path: "a/1.md", scroll: 1, updated_at: 1 } as ProgressEntry]);
  const progress = shelf.progress.get();
  assert.equal(progress["a"]?.text?.chapterLabel, "1");
  assert.equal(shelf.progress.get(), progress);
  assert.deepEqual(seen.splice(0), ["progress"]);

  sources.narration.set({
    ...NOTHING_SYNCING,
    ...rollUp([
      { book_slug: "a", done: 1, total: 2, pending: 1, failed: 0 },
      { book_slug: "b", done: 2, total: 2, pending: 0, failed: 0 },
    ]),
  });
  assert.deepEqual([...shelf.generating.get()], ["a"]);
  assert.equal(shelf.progress.get(), progress);
  assert.deepEqual(seen.splice(0), ["generating"]);

  sources.downloadedText.set(new Set());
  assert.deepEqual([...shelf.unavailableOffline.get() ?? []], ["a"]);
  assert.deepEqual(seen.splice(0), ["unavailableOffline"]);

  for (const stop of stops) stop();
  sources.downloadedText.set(null);
  assert.deepEqual(seen, []);
  assert.equal(shelf.unavailableOffline.get(), undefined, "a value read later is current");
});
