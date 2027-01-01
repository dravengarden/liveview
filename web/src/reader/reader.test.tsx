import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect, Layer, Stream } from "effect";
import type { AtomRegistry } from "effect/reactivity";
import { memoryStore } from "@/_store/store.domain.ts";
import type { BookAudioPlan } from "@/audio/book-plan.domain.ts";
import { English } from "@/i18n/i18n.fixtures.ts";
import { engine, IDLE_STATE } from "@/playback/playback.fixtures.ts";
import { OfflineAudio } from "@/playback/playback.service.ts";
import { LiveUpdates, type LiveUpdateHandlers } from "@/sync/sync.service.ts";
import { seededRegistry } from "@/testing/registry.ts";
import type { TreeNode } from "@/types/content.domain";
import { articleHtml } from "./article.model.ts";
import { linkTarget, resolveDocPath, splitFences } from "./article.domain.ts";
import { keepIfSame, sameProgress } from "./catalog.domain.ts";
import {
  allExpanded,
  bookAudioCache,
  contentsNodes,
  deployStamps,
  parentPaths,
} from "./contents.domain.ts";
import { csvDocument, excalidrawDocument, jsonDocument, latexDocument } from "./documents.model.ts";
import { createReactions, domHost } from "./dom-host.ts";
import { chapterUnavailable, unavailableBooks } from "./offline.domain.ts";
import * as Fixtures from "./reader.fixtures.ts";
import { NO_CHAPTER } from "./chapter.domain.ts";
import {
  chapterAudio,
  contentsTree,
  goToPlaying,
  liveReading,
  neighbours,
  openBook,
  openBookPreload,
  openChapterLabel,
  openContents,
  playingElsewhere,
  playingPath,
  readAloud,
  readingAloud,
  unavailableChapters,
  windowTitle,
} from "./reader.model.ts";
import { ReaderCatalog, ReaderNavigation } from "./reader.service.ts";
import { type KeyPress, shortcutAction, steppedRate } from "./shortcuts.domain.ts";
import { keyboard, shortcutsOpen } from "./shortcuts.model.ts";

const seeded = (fixture: Layer.Layer<never>): AtomRegistry.AtomRegistry =>
  seededRegistry(Layer.merge(fixture, English));

/** Every service the fixture provides, except those in `parts`. */
const seededWith = (
  fixture: Layer.Layer<never>,
  ...parts: Layer.Layer<never>[]
): AtomRegistry.AtomRegistry =>
  seeded(parts.reduce((merged, part) => Layer.merge(merged, part), fixture));

const OPEN = "field-guide/shore/tides.md";

/** Navigation that records where it was sent, over a location a test can move. */
function navigation() {
  const location = memoryStore<{ path: string | null; lang: string; rendition: string }>({
    path: OPEN,
    lang: "en",
    rendition: "text",
  });
  const calls: unknown[][] = [];
  const note = (name: string) => (...args: unknown[]): void => void calls.push([name, ...args]);
  const layer = Layer.succeed(ReaderNavigation, {
    location,
    chapter: memoryStore({ ...NO_CHAPTER, content: "" }),
    openFile: note("openFile"),
    openChapter: note("openChapter"),
    retry: note("retry"),
    enterBook: note("enterBook"),
    openAudiobook: note("openAudiobook"),
    backToLanding: note("backToLanding"),
    switchLang: note("switchLang"),
    switchRendition: note("switchRendition"),
    followAudioChapter: note("followAudioChapter"),
    applyLive: note("applyLive"),
    start: () => () => undefined,
  });
  return { location, calls, layer };
}

// ---- models ----

test("the open book, its contents and the neighbours follow the location", () => {
  const registry = seeded(Fixtures.OpenChapter);
  assert.equal(registry.get(openBook)?.label, "Field Guide");
  // A titled book hides its root folder.
  assert.deepEqual(registry.get(openContents), Fixtures.SHORT_CONTENTS);
  assert.equal(registry.get(openChapterLabel), "Reading the tides");
  assert.equal(registry.get(windowTitle), "Reading the tides · Field Guide");
  assert.deepEqual(registry.get(neighbours), {
    prev: { path: "field-guide/README.md", label: "Before you go" },
    next: { path: "field-guide/shore/birds.md", label: "Wading birds" },
  });
});

test("the shelf has no open book and names the window after the app", () => {
  const registry = seeded(Fixtures.NothingOpen);
  assert.equal(registry.get(openBook), null);
  assert.equal(registry.get(neighbours), null);
  assert.equal(registry.get(windowTitle), "LiveView");
});

test("reading aloud marks the chapter the engine plays", () => {
  const playing = seeded(Fixtures.PlayingContents);
  assert.equal(playing.get(playingPath), "field-guide/shore/tides.md");
  assert.equal(playing.get(readingAloud), true);
  const silent = seeded(Fixtures.ShortContents);
  assert.equal(silent.get(playingPath), null);
  assert.equal(silent.get(readingAloud), false);
});

test("reading aloud hands the engine the open text chapter, before the tap's task ends", () => {
  const calls: unknown[][] = [];
  const { fixture } = engine(IDLE_STATE, {
    playChapter: (...args) => void calls.push(args),
  });
  const registry = seededWith(Fixtures.BookOpen, fixture);
  const speak = registry.get(readAloud);
  assert.equal(calls.length, 0);
  speak();
  assert.equal(calls.length, 1);
  const [chapter, queue, autoplay] = calls[0]!;
  assert.deepEqual(chapter, {
    bookSlug: "field-guide",
    bookLabel: "Field Guide",
    cover: false,
    chapterPath: OPEN,
    lang: "en",
    rendition: "text",
  });
  assert.equal((queue as unknown[]).length, 6);
  assert.equal(autoplay, true);

  const shelf = seededWith(Fixtures.OnShelf, fixture);
  shelf.get(readAloud)();
  assert.equal(calls.length, 1, "nothing is open on the shelf");
});

test("what plays is opened in its own mode, and only offered while it is elsewhere", () => {
  const nav = navigation();
  const { fixture, transport } = engine(IDLE_STATE);
  const registry = seededWith(Fixtures.BookOpen, nav.layer, fixture);
  const go = registry.get(goToPlaying);
  registry.mount(playingElsewhere);
  go();
  assert.deepEqual(nav.calls, [], "nothing is loaded");

  const loaded = {
    bookSlug: "field-guide",
    bookLabel: "Field Guide",
    cover: false,
    chapterPath: OPEN,
    chapterLabel: "",
    lang: "zh",
    rendition: "text",
  };
  transport.set((now) => ({ ...now, nowPlaying: loaded }));
  assert.equal(registry.get(playingElsewhere), false);
  nav.location.set((now) => ({ ...now, path: null }));
  assert.equal(registry.get(playingElsewhere), true);
  go();
  transport.set((now) => ({ ...now, nowPlaying: { ...loaded, rendition: "audio" } }));
  go();
  assert.deepEqual(nav.calls, [
    ["openFile", OPEN, "zh", "text", "playing"],
    ["openAudiobook", "field-guide", OPEN, "playing"],
  ]);
});

test("one refresh of the contents lasts as long as the edition is open, and feeds the downloads", async () => {
  const nav = navigation();
  const refreshed: TreeNode[] = [{
    name: "Reading the tides",
    path: OPEN,
    is_dir: false,
    children: [],
    audio: {
      en: {
        id: "en",
        default_voice: "narrator",
        voices: [{
          id: "narrator",
          label: "Narrator",
          status: "ready",
          audio_hash: "sound",
          marks_hash: "marks",
          bytes: 9,
        }],
      },
    },
  }];
  let refreshes = 0;
  const plans: BookAudioPlan[] = [];
  const audio = Layer.succeed(OfflineAudio, {
    available: true,
    cacheStates: memoryStore(new Map()),
    contents: () => {
      refreshes++;
      return Stream.concat(Stream.succeed(refreshed), Stream.never);
    },
    voicePreference: () => memoryStore(null),
    retryFailed: Effect.void,
    allowMobileData: () => Effect.void,
    preload: (plan) => Effect.andThen(Effect.sync(() => void plans.push(plan)), Effect.never),
    syncLibrary: Effect.never,
  });
  const { fixture, transport } = engine(IDLE_STATE);
  const registry = seededWith(Fixtures.BookOpen, nav.layer, audio, fixture);
  registry.mount(openBookPreload);
  assert.deepEqual(registry.get(contentsTree), refreshed);
  assert.equal(registry.get(chapterAudio).get(OPEN)?.voice.id, "narrator");
  const job = { path: OPEN, hash: "sound", marksHash: "marks", bytes: 9, voice: "narrator" };
  assert.deepEqual(plans.at(-1), { paths: [OPEN], jobs: [job], focus: OPEN });
  const started = plans.length;

  // Another chapter moves the focus; it starts no new refresh.
  nav.location.set((now) => ({ ...now, path: "field-guide/README.md" }));
  assert.equal(refreshes, 1);
  assert.equal(plans.length, started + 1);
  assert.equal(plans.at(-1)?.focus, "field-guide/README.md");

  // The listener's chapter leads while it plays here. That is the first plan again,
  // and it starts anew: the downloader follows the plan started last.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const nowPlaying = {
    bookSlug: "field-guide",
    bookLabel: "",
    cover: false,
    chapterPath: OPEN,
    chapterLabel: "",
    lang: "en",
    rendition: "text",
  };
  transport.set((now) => ({ ...now, nowPlaying, playing: true }));
  assert.equal(plans.at(-1)?.focus, OPEN);
  const playing = plans.length;
  transport.set((now) => ({ ...now, buffering: true }));
  assert.equal(plans.length, playing);

  nav.location.set((now) => ({ ...now, path: null }));
  assert.deepEqual(plans.at(-1), { paths: [], jobs: [], focus: null });
});

test("live updates keep one connection and refresh the book that is open then", () => {
  const nav = navigation();
  const trees: unknown[][] = [];
  let handlers: LiveUpdateHandlers | undefined;
  let connections = 0;
  const live = Layer.succeed(LiveUpdates, {
    open: (next) => {
      handlers = next;
      connections++;
      return () => void connections--;
    },
  });
  const catalog = Layer.succeed(ReaderCatalog, {
    books: memoryStore([]),
    textForest: memoryStore([]),
    loaded: memoryStore(true),
    audioForest: memoryStore([]),
    spines: memoryStore({}),
    recent: memoryStore([]),
    loadSpine: () => Promise.resolve([]),
    putSpine: () => undefined,
    load: () => Promise.resolve(),
    refresh: () => Promise.resolve(),
    refreshRecent: () => Promise.resolve(),
    applyTree: (...args) => void trees.push(args),
    watchDeploys: Effect.void,
  });
  const registry = seeded(Layer.mergeAll(nav.layer, live, catalog));
  const stop = registry.mount(liveReading);
  handlers?.onTreeUpdate([]);
  nav.location.set((now) => ({ ...now, path: null }));
  handlers?.onTreeUpdate([]);
  handlers?.onContentUpdate(OPEN, "en", "markdown", "<p>new</p>");
  assert.deepEqual(trees, [[[], "field-guide"], [[], null]]);
  assert.deepEqual(nav.calls, [["applyLive", OPEN, "en", "markdown", "<p>new</p>"]]);
  assert.equal(connections, 1);
  stop();
});

test("only while offline are chapters out of reach", () => {
  assert.equal(seeded(Fixtures.ShortContents).get(unavailableChapters), undefined);
  const missing = seeded(Fixtures.OfflineContents).get(unavailableChapters);
  assert.equal(missing?.(OPEN), false);
  assert.equal(missing?.("field-guide/hills/heather.md"), true);
});

test("each document model says what its viewer can show", () => {
  const latex = (fixture: Layer.Layer<never>) => seeded(fixture).get(latexDocument);
  assert.equal(latex(Fixtures.EmptyLatex).state, "loading");
  assert.equal(latex(Fixtures.LatexWithoutTypesetter).state, "raw");
  const ready = latex(Fixtures.LatexDocument);
  assert.ok(ready.state === "ready");
  assert.match(ready.html, /<h2>Tides<\/h2> The <strong>range<\/strong> is <span role="math">h = a \+ b/);

  assert.equal(seeded(Fixtures.BrokenExcalidraw).get(excalidrawDocument).state, "invalid");
  assert.equal(seeded(Fixtures.EmptyExcalidraw).get(excalidrawDocument).state, "unavailable");
  assert.equal(seeded(Fixtures.ExcalidrawDocument).get(excalidrawDocument).state, "ready");

  assert.deepEqual(seeded(Fixtures.CsvDocument).get(csvDocument), {
    header: ["Station", "High", "Low"],
    rows: [["North Pier", "4.8", "0.9"], ["Quay, old", "4.6", "1.1"]],
  });
  assert.equal(seeded(Fixtures.EmptyCsv).get(csvDocument), null);
  assert.equal(seeded(Fixtures.BrokenJson).get(jsonDocument), '{"station": "North Pier",');
});

test("an unchanged chapter keeps the article's HTML by identity", () => {
  const registry = seeded(Fixtures.OpenChapter);
  registry.mount(articleHtml);
  assert.equal(registry.get(articleHtml), registry.get(articleHtml));
});

test("the ? key opens the cheat-sheet", () => {
  const registry = seeded(Fixtures.OtherKeyboard);
  assert.equal(registry.get(shortcutsOpen), false);
  // The fixture's page presses it as soon as the keyboard listens.
  registry.mount(shortcutsOpen);
  registry.mount(keyboard);
  assert.equal(registry.get(shortcutsOpen), true);
});

// ---- rules ----

const press = (key: string, more: Partial<KeyPress> = {}): KeyPress => ({
  key,
  code: key === " " ? "Space" : key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...more,
});

test("plain reading keeps Space, the arrows and browser back for the browser", () => {
  const idle = { apple: false, playback: false };
  for (const key of [" ", "ArrowLeft", "ArrowRight", "<", ">"]) {
    assert.equal(shortcutAction(press(key), idle), null);
  }
  assert.equal(shortcutAction(press("ArrowLeft", { ctrlKey: true }), idle), null);
  assert.equal(shortcutAction(press("?", { shiftKey: true }), idle), "help");
});

test("each platform uses its own modifier for chapters", () => {
  const next = (apple: boolean, more: Partial<KeyPress>) =>
    shortcutAction(press("ArrowRight", more), { apple, playback: true });
  assert.equal(next(true, { metaKey: true }), "nextChapter");
  assert.equal(next(true, { ctrlKey: true }), null);
  assert.equal(next(false, { ctrlKey: true }), "nextChapter");
  assert.equal(next(false, { metaKey: true }), null);
  assert.equal(next(false, {}), "forward");
  assert.equal(next(false, { shiftKey: true }), null);
  assert.equal(shortcutAction(press(" "), { apple: false, playback: true }), "playPause");
});

test("speed steps stay within the offered rates", () => {
  assert.equal(steppedRate(1, 1), 1.25);
  assert.equal(steppedRate(0.75, -1), 0.75);
  assert.equal(steppedRate(3.75, 1), 3.75);
  assert.equal(steppedRate(1.1, 1), 1.25);
});

test("document links resolve against the chapter that contains them", () => {
  assert.equal(resolveDocPath("book/part/one.md", "../two.md"), "book/two.md");
  assert.equal(resolveDocPath("book/part/one.md", "/other/x.md"), "other/x.md");
  assert.deepEqual(linkTarget("book/a.md", "https://example.org"), { kind: "external" });
  assert.deepEqual(linkTarget("book/a.md", "#top"), { kind: "anchor", id: "top" });
  assert.deepEqual(linkTarget("book/a.md", "b.md"), { kind: "chapter", path: "book/b.md" });
  assert.deepEqual(linkTarget("book/a.md", "b.zip"), { kind: "none" });
  assert.deepEqual(linkTarget("book/a.md", "b.zip#x.md"), { kind: "none" });
  const section = { kind: "chapter", path: "book/b.md", section: "low-tide" };
  assert.deepEqual(linkTarget("book/a.md", "b.md#low-tide"), section);
  assert.deepEqual(linkTarget("book/part/a.md", "../b.markdown#low-tide"), {
    ...section,
    path: "book/b.markdown",
  });
  assert.deepEqual(linkTarget("book/a.md", "b.md#"), { kind: "chapter", path: "book/b.md" });
  // As the renderer writes a link to a Chinese heading, and one with a lone "%".
  const encoded = "#%E4%BD%8E%E6%BD%AE";
  assert.deepEqual(linkTarget("book/a.md", encoded), { kind: "anchor", id: "低潮" });
  assert.deepEqual(linkTarget("book/a.md", `b.md${encoded}`), { ...section, section: "低潮" });
  assert.deepEqual(linkTarget("book/a.md", "b.md#50%"), { ...section, section: "50%" });
  // The chapter on the page is not opened again.
  assert.deepEqual(linkTarget("book/a.md", "a.md#low-tide"), { kind: "anchor", id: "low-tide" });
});

test("Interactive View fences become placeholders and give their JSON back", () => {
  const { html, fences } = splitFences(
    '<p>a</p><pre lang="interactive-view"><code>{&quot;x&quot;:&quot;&amp;lt;&quot;}</code></pre><p>b</p>',
  );
  assert.equal(html, '<p>a</p><div data-iv-slot="0" class="lv-interactive-view"></div><p>b</p>');
  assert.deepEqual(fences, ['{"x":"&lt;"}']);
});

test("a refresh that changed nothing keeps the values it had", () => {
  const before = [{ a: 1 }];
  assert.equal(keepIfSame([{ a: 1 }])(before), before);
  assert.deepEqual(keepIfSame([{ a: 2 }])(before), [{ a: 2 }]);
  const at = (scroll: number) => [{ path: "p", scroll, updated_at: scroll }];
  assert.equal(sameProgress(at(0.5), [{ path: "p", scroll: 0.5, updated_at: 9 }]), true);
  assert.equal(sameProgress(at(0.5), at(0.6)), false);
});

const t = (key: string): string => key;
const leaf = (path: string): TreeNode => ({ name: path, path, is_dir: false, children: [] });
const dir = (path: string, children: TreeNode[]): TreeNode => ({ name: path, path, is_dir: true, children });

test("contents rows show the edition's title, and a folder is out of reach with its chapters", () => {
  const tree = [dir("d", [{ ...leaf("d/a"), titles: { zh: "甲" } }, leaf("d/b")]), leaf("c")];
  const rows = contentsNodes(tree, {
    t,
    lang: "zh",
    unavailable: (path) => path.startsWith("d/"),
    audio: new Map(),
    loadedPath: "c",
    cache: null,
  });
  assert.deepEqual(rows.map((row) => row.unavailable), [true, false]);
  assert.deepEqual(rows[0]?.children.map((row) => row.label), ["甲", "d/b"]);
  assert.deepEqual(rows[1]?.audio, { current: true, detail: "", failed: false, cache: null });
});

test("the folders around a chapter are listed outermost first", () => {
  const tree = [dir("a", [dir("a/b", [leaf("a/b/c")])]), leaf("d")];
  assert.deepEqual(parentPaths(tree, "a/b/c"), ["a", "a/b"]);
  assert.deepEqual(parentPaths(tree, "missing"), []);
  assert.equal(allExpanded(tree, new Set(["a"])), false);
  assert.equal(allExpanded(tree, new Set(["a", "a/b"])), true);
  assert.equal(allExpanded([leaf("d")], new Set()), false);
});

test("a book's audio is counted by what this device holds", () => {
  const info = (hash: string | null) => ({
    voice: { id: "v", label: "V", status: "ready" as const, audio_hash: hash, marks_hash: null, bytes: null },
  });
  assert.deepEqual(
    bookAudioCache(
      new Map([["a", info("1")], ["b", info("2")], ["c", info(null)]]),
      new Map([["1", "cached"], ["2", "failed"]]),
    ),
    { done: 1, total: 3, failed: true, waiting: false },
  );
  const rest = bookAudioCache(new Map([["a", info("1")]]), new Map([["1", "waiting-consent"]]));
  assert.equal(rest.waiting, true);
});

test("the update stamp is left out while the book is new", () => {
  const day = Date.UTC(2026, 0, 5, 12);
  const label = (key: string): string => key;
  assert.equal(deployStamps({ created: day, updated: day }, "en", label), "landing.added");
  assert.equal(deployStamps({ created: 0, updated: undefined }, "en", label), "");
});

test("offline marks only what was not downloaded", () => {
  const book = {
    ...seeded(Fixtures.OpenChapter).get(openBook)!,
    slug: "b",
  };
  const stored = new Set(["b/text/en/one.md", "b/text/zh/two.md"]);
  const inZh = chapterUnavailable(stored, { lang: "zh", rendition: "text" }, book)!;
  // Untranslated pages fall back to the default edition, English.
  assert.deepEqual(["b/one.md", "b/two.md", "b/three.md"].map(inZh), [false, false, true]);
  assert.equal(chapterUnavailable(null, { lang: "zh", rendition: "text" }, book), undefined);
  assert.equal(chapterUnavailable(stored, { lang: "zh", rendition: "audio" }, book), undefined);
  assert.deepEqual(unavailableBooks(stored, [book, { ...book, slug: "c" }]), new Set(["c"]));
  assert.equal(unavailableBooks(null, [book]), undefined);
});

// ---- the DOM bridge ----

test("a new input updates the element in place; only a lasting detach unmounts", async () => {
  const log: string[] = [];
  const attach = domHost<HTMLElement, string>({
    update: (_element, input) => log.push(input),
    unmount: () => log.push("unmount"),
  });
  const element = {} as HTMLElement;
  const first = attach("one")(element);
  // React swaps ref callbacks within one commit.
  first?.();
  const second = attach("two")(element);
  await Promise.resolve();
  assert.deepEqual(log, ["one", "two"]);
  second?.();
  await Promise.resolve();
  assert.deepEqual(log, ["one", "two", "unmount"]);
});

test("reactions run again only when their own inputs change, after every cleanup", () => {
  const log: string[] = [];
  const effects = createReactions();
  const settle = (a: number, b: number): void =>
    effects.settle([
      { on: [a], run: () => (log.push(`a${a}`), () => void log.push(`-a${a}`)) },
      { on: [b], run: () => (log.push(`b${b}`), () => void log.push(`-b${b}`)) },
    ]);
  settle(1, 1);
  settle(1, 2);
  settle(2, 3);
  effects.dispose();
  assert.deepEqual(log, ["a1", "b1", "-b1", "b2", "-a1", "-b2", "a2", "b3", "-a2", "-b3"]);
});
