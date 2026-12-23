import { test } from "bun:test";
import assert from "node:assert/strict";
import { English } from "@/i18n/i18n.fixtures.ts";
import { i18n } from "@/i18n/i18n.model.ts";
import type { UserLibrary } from "@/libraryOrganization.domain.ts";
import { seededRegistry } from "@/testing/registry.ts";
import type { BookProgress } from "@/types/content.domain.ts";
import {
  AT_ROOT,
  breadcrumb,
  type Browse,
  continueShelf,
  folderLabel,
  offersKinds,
  searchCatalog,
  searchIndexes,
  settleBrowse,
  shelfDirectories,
  shelfResults,
  shelfTaxonomy,
  tagPreviewCounts,
  toggleTag,
  withoutFilters,
} from "./browse.domain.ts";
import { type ShelfCardInput, shelfCardText } from "./card.domain.ts";
import { reading, title } from "./library.fixtures.ts";
import { firstBatch, nextBatch, rememberPosition } from "./paging.domain.ts";
import { shelfEntries } from "./shelf.domain.ts";

const books = [
  title("tides", "Tides", { author: "Ines", collection: "Nature", tags: ["topic.sea"] }),
  title("moss", "Moss", { collection: "Nature", tags: ["topic.land"] }),
  title("loose", "Loose Leaf", { description: "About the sea" }),
  title("runbook", "Runbook", { manifest: false }),
];
const library: UserLibrary = {
  revision: 1,
  directories: [
    { id: "out", name: "Outdoors", parent: null },
    { id: "coast", name: "Coast", parent: "out" },
  ],
  placements: { tides: "coast", moss: "out" },
};
function shelf(query: string, browse: Partial<Browse> = {}, own: UserLibrary | null = library) {
  const directories = shelfDirectories(books, own, "en");
  const byId = new Map(directories.map((dir) => [dir.id, dir]));
  return {
    query,
    browse: { ...AT_ROOT, ...browse },
    entries: shelfEntries(books),
    directories,
    library: own,
    progress: {} as Record<string, BookProgress>,
    matches: searchCatalog(books, searchIndexes(books, own, byId), query),
  };
}
const slugs = (entries: readonly { readonly book: { readonly slug: string } }[]): string =>
  entries.map((entry) => entry.book.slug).join(" ");

test("the root lists folders and unfiled titles", () => {
  const root = shelfResults(shelf(""));
  assert.equal(root.atRoot, true);
  assert.equal(slugs(root.listed), "loose runbook");
  assert.deepEqual(root.folders.map(({ directory }) => directory.id), ["out"]);
  assert.equal(root.visible.length, 4);

  const authored = shelfResults(shelf("", {}, null));
  assert.deepEqual(authored.folders.map(({ directory }) => directory.name), ["Nature"]);
  assert.equal(slugs(authored.listed), "loose runbook");
});

test("a folder lists its own titles and its child folders", () => {
  const out = shelfResults(shelf("", { directory: "out" }));
  assert.equal(slugs(out.listed), "moss");
  assert.deepEqual(out.folders.map(({ directory }) => directory.id), ["coast"]);
  assert.notEqual(out.positionKey, shelfResults(shelf("")).positionKey);
});

test("search finds titles by folder path and the folders themselves; a filter hides folders", () => {
  const found = shelfResults(shelf("coast"));
  assert.equal(found.searching, true);
  assert.equal(found.atRoot, false);
  assert.equal(slugs(found.listed), "tides");
  assert.deepEqual(found.folders.map(({ directory }) => directory.id), ["coast"]);
  assert.ok(found.folders[0]?.highlights?.length);
  const filtered = shelfResults(shelf("coast", { tags: new Set(["topic.sea"]) }));
  assert.equal(filtered.filterCount, 1);
  assert.equal(filtered.folders.length, 0);
});

test("facet counts preview each candidate beside the choices already made", () => {
  const { tags } = shelfTaxonomy(books);
  const counts = tagPreviewCounts(shelf("", { tags: new Set(["topic.sea"]) }), tags);
  assert.equal(counts.get("topic.sea"), 1);
  assert.equal(counts.get("topic.land"), 2);
});

test("clearing filters keeps the folder, and a tag toggles", () => {
  const place = toggleTag({ ...AT_ROOT, directory: "out", kind: "docs" }, "x");
  assert.deepEqual([...place.tags], ["x"]);
  assert.equal(toggleTag(place, "x").tags.size, 0);
  assert.deepEqual(withoutFilters(place), { ...AT_ROOT, directory: "out" });
});

test("settling drops only what the catalog no longer has", () => {
  const taxonomy = shelfTaxonomy(books);
  const directories = shelfDirectories(books, library, "en");
  const valid = { ...AT_ROOT, directory: "out", tags: new Set(["topic.sea"]) };
  assert.equal(settleBrowse(valid, taxonomy, directories, true), valid);
  const stale = { ...valid, directory: "gone", tags: new Set(["topic.sea", "gone"]) };
  const settled = settleBrowse(stale, taxonomy, directories, true);
  assert.equal(settled.directory, null);
  assert.deepEqual([...settled.tags], ["topic.sea"]);
  assert.equal(settleBrowse(stale, taxonomy, [], false).directory, "gone");
});

test("a folder's path is its label and breadcrumb", () => {
  const directories = shelfDirectories(books, library, "en");
  const byId = new Map(directories.map((dir) => [dir.id, dir]));
  assert.equal(folderLabel(library, byId, "tides"), byId.get("coast")?.path);
  assert.equal(folderLabel(library, byId, "loose"), "");
  assert.equal(folderLabel(null, byId, "tides"), undefined);
  assert.deepEqual(breadcrumb(library, byId.get("coast"), "coast").map((dir) => dir.name), [
    "Outdoors",
    "Coast",
  ]);
  assert.deepEqual(breadcrumb(null, undefined, "Nature"), []);
});

test("Continue lists started titles, last opened first", () => {
  const progress = {
    moss: { text: reading("moss", "One", 0.1, 5) },
    tides: { text: reading("tides", "Two", 0.4, 1) },
  };
  assert.equal(slugs(continueShelf(books, progress, shelfEntries(books))), "tides moss");
  assert.equal(offersKinds(shelfEntries(books)), true);
  assert.equal(offersKinds(shelfEntries(books.slice(0, 3))), false);
});

test("a card says where to resume, why it matched, or what it is about", () => {
  const { t } = seededRegistry(English).get(i18n);
  const text = (slug: string, extra: Partial<ShelfCardInput> = {}) =>
    shelfCardText({
      entry: shelfEntries(books).find((entry) => entry.book.slug === slug)!,
      progress: undefined,
      generating: false,
      resumeOnly: false,
      folder: undefined,
      match: undefined,
      unavailableOffline: false,
      ...extra,
    }, t);
  const plain = (segments: readonly { readonly text: string }[] | undefined): string | undefined =>
    segments?.map((segment) => segment.text).join("");

  assert.deepEqual(text("tides").byline.map(plain), ["Nature", "Ines"]);
  assert.equal(plain(text("tides", { folder: "Outdoors / Coast" }).byline[0]), "Outdoors / Coast");
  assert.equal(text("runbook").byline.length, 1, "a title with no byline says what it is");

  assert.equal(plain(text("loose").note?.segments), "About the sea");
  assert.notEqual(plain(text("loose", { unavailableOffline: true }).note?.segments), "About the sea");

  const both = {
    text: reading("tides", "Written", 0.423, 4),
    audio: reading("tides", "Spoken", 0.9, 1),
  };
  const resumed = text("tides", { progress: both });
  assert.match(resumed.resumeLine!, /Spoken · 90%$/);
  assert.equal(resumed.note, undefined);
  assert.doesNotMatch(
    text("runbook", { progress: { text: reading("runbook", "Setup", 0.5, 1) } }).resumeLine!,
    /%/,
  );

  const match = shelf("sea").matches.get("loose")!;
  assert.match(plain(text("loose", { match }).note?.segments)!, /sea/);
});

test("rows mount in bounded batches, and old scroll positions are forgotten", () => {
  assert.equal(nextBatch(firstBatch, 40), firstBatch * 2);
  assert.equal(nextBatch(38, 40), 40);
  const positions = new Map<string, number>();
  for (let i = 0; i < 60; i++) rememberPosition(positions, `k${i}`, i);
  assert.equal(positions.size, 50);
  assert.equal(positions.has("k9"), false);
  assert.equal(positions.get("k59"), 59);
});
