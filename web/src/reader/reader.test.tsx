import { test } from "bun:test";
import assert from "node:assert/strict";
import { Layer } from "effect";
import type { AtomRegistry } from "effect/reactivity";
import type { AppServices } from "@/app-runtime.ts";
import { English } from "@/i18n/i18n.fixtures.ts";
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
import {
  neighbours,
  openBook,
  openChapterLabel,
  openContents,
  playingPath,
  readingAloud,
  windowTitle,
} from "./reader.model.ts";
import { type KeyPress, shortcutAction, steppedRate } from "./shortcuts.domain.ts";
import { keyboard, shortcutsOpen } from "./shortcuts.model.ts";

const seeded = (fixture: Layer.Layer<never, unknown>): AtomRegistry.AtomRegistry =>
  seededRegistry(Layer.merge(fixture, English) as Layer.Layer<AppServices>);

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

test("each document model says what its viewer can show", () => {
  const latex = (fixture: Layer.Layer<never, unknown>) => seeded(fixture).get(latexDocument);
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
    { done: 1, total: 3, failed: true },
  );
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
