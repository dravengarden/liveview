import { type Fixture, mergeFixtures, valueFixture } from "@construct/core";
import { Effect } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import type { UserLibrary } from "@/libraryOrganization.domain.ts";
import type { Book, BookProgress, ReadingProgress } from "@/types/content.domain.ts";
import {
  type LibraryServices,
  OrganizationRejected,
  Shelf,
  ShelfPreferences,
  UserOrganization,
} from "./library.service.ts";
import { DEFAULT_SHELF_GROUP, DEFAULT_SHELF_SORT, type ShelfSort } from "./shelf.domain.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 0, 15);

/** A catalog title; `kinds` are its renditions. */
export function title(
  slug: string,
  label: string,
  extra: Partial<Book> = {},
  kinds: readonly ("text" | "audio")[] = ["text"],
): Book {
  return {
    slug,
    label,
    cover: false,
    backdrop: false,
    default_rendition: kinds[0] ?? "text",
    renditions: kinds.map((kind) => ({ kind, label: kind, default_lang: "en", langs: [] })),
    default_lang: "en",
    langs: [],
    manifest: true,
    created_at: NOW,
    updated_at: NOW,
    ...extra,
  };
}

export const reading = (
  slug: string,
  chapterLabel: string,
  fraction: number,
  daysAgo: number,
): ReadingProgress => ({
  path: `${slug}/chapter.md`,
  chapterLabel,
  scroll: 0,
  fraction,
  updatedAt: NOW - daysAgo * DAY,
});

const CATALOG: Book[] = [
  title("tides", "The Tide Tables", {
    author: "Ines Marlow",
    collection: "Field Guides",
    description: "Reading the coast by the moon, the wind and the shape of the shore.",
    tags: ["subject.nature", "level.beginner"],
  }, ["text", "audio"]),
  title("lichen", "Lichen and Stone", {
    author: "Tomas Okafor",
    collection: "Field Guides",
    description: "Slow life on hard surfaces.",
    tags: ["subject.nature", "level.advanced"],
  }),
  title("bridges", "Bridges That Stood", {
    author: "Hana Lindqvist",
    collection: "Engineering",
    description: "Twelve spans and why they are still there.",
    tags: ["subject.engineering", "history"],
  }, ["audio"]),
  title("queues", "Queues in Practice", {
    collection: "Engineering",
    description: "Backpressure, batching and the cost of waiting.",
    tags: ["subject.engineering", "level.advanced"],
  }),
  title("letters", "Letters from the Lighthouse", {
    author: "Ines Marlow",
    description: "A year of weather, told one evening at a time.",
    tags: ["history"],
  }, ["text", "audio"]),
  title("runbook", "Operations Runbook", { manifest: false, tags: ["level.beginner"] }),
].map((book, i) => ({ ...book, created_at: NOW - i * DAY, updated_at: NOW - i * DAY }));

const PROGRESS: Record<string, BookProgress> = {
  tides: { text: reading("tides", "Neap and Spring", 0.42, 1), audio: reading("tides", "Moonrise", 0.13, 3) },
  letters: { text: reading("letters", "October", 0.77, 2) },
  queues: { text: reading("queues", "Little's Law", 1, 5) },
};

const FOLDERS: UserLibrary = {
  revision: 7,
  directories: [
    { id: "outdoors", name: "Outdoors", parent: null },
    { id: "coast", name: "Coast", parent: "outdoors" },
    { id: "work", name: "Work", parent: null },
  ],
  placements: { tides: "coast", lichen: "outdoors", bridges: "work", queues: "work" },
};

export interface ShelfScene {
  readonly books?: Book[];
  readonly loaded?: boolean;
  readonly progress?: Record<string, BookProgress>;
  readonly generating?: readonly string[];
  readonly unavailableOffline?: readonly string[];
  readonly library?: UserLibrary | null;
  readonly canUndo?: boolean;
  readonly sort?: ShelfSort;
  readonly change?: Effect.Effect<void, OrganizationRejected>;
}

/** Every library service, from what a scene shows. */
export function libraryFixture(scene: ShelfScene = {}): Fixture<LibraryServices> {
  const change = scene.change ?? Effect.void;
  return mergeFixtures(
    valueFixture(Shelf, {
      books: memoryStore(scene.books ?? CATALOG),
      loaded: memoryStore(scene.loaded ?? true),
      progress: memoryStore(scene.progress ?? PROGRESS),
      generating: memoryStore<ReadonlySet<string>>(new Set(scene.generating)),
      unavailableOffline: memoryStore<ReadonlySet<string> | undefined>(
        scene.unavailableOffline && new Set(scene.unavailableOffline),
      ),
    }),
    mergeFixtures(
      valueFixture(ShelfPreferences, {
        sort: memoryStore(scene.sort ?? DEFAULT_SHELF_SORT),
        group: memoryStore(DEFAULT_SHELF_GROUP),
        collapsedGroups: memoryStore<ReadonlySet<string>>(new Set()),
      }),
      valueFixture(UserOrganization, {
        library: memoryStore(scene.library === undefined ? FOLDERS : scene.library),
        canUndo: memoryStore(scene.canUndo ?? false),
        change: () => change,
        undo: change,
      }),
    ),
  );
}

/** Folders two levels deep, titles in progress, both renditions and a docs tree. */
export const Shelved = libraryFixture();
/** Before the reader has organized anything: authored collections are the folders. */
export const Collections = libraryFixture({ library: null });
/** Nobody answered yet, or the server refuses to before a sign-in. */
export const UnknownLibrary = libraryFixture({
  books: [],
  progress: {},
  library: null,
  loaded: false,
});
export const EmptyLibrary = libraryFixture({ books: [], progress: {}, library: null });
/** Airplane mode, with one title being narrated when the connection dropped. */
export const OfflineLibrary = libraryFixture({
  unavailableOffline: ["lichen", "queues", "runbook"],
  generating: ["letters"],
});

/** Far more of everything than one screen holds. */
const range = <T>(length: number, make: (i: number) => T): T[] => Array.from({ length }, (_, i) => make(i));
const hugeBooks = range(2_000, (i) =>
  title(`volume-${i}`, `Volume ${i} of the Unabridged Coastal Survey`, {
    author: `Surveyor ${i % 90}`,
    description: `Soundings, sketches and corrections for sheet ${i}.`,
    tags: [`sheet.${i % 60}`, `region.${i % 9}`],
    updated_at: NOW - i * 60_000,
  }, i % 3 === 0 ? ["text", "audio"] : ["text"]));
export const HugeLibrary = libraryFixture({
  books: hugeBooks,
  progress: Object.fromEntries(range(120, (i) => [
    `volume-${i * 7}`,
    { text: reading(`volume-${i * 7}`, `Sheet ${i}`, (i % 90) / 100, i) },
  ])),
  library: {
    revision: 1,
    directories: range(120, (i) => ({
      id: `folder-${i}`,
      name: `Expedition ${i}`,
      parent: i % 4 === 0 ? null : `folder-${i - 1}`,
    })),
    placements: Object.fromEntries(range(1_500, (i) => [`volume-${i}`, `folder-${i % 120}`])),
  },
});

export const alternatives = {
  collections: { layer: Collections },
  offline: { layer: OfflineLibrary },
};
export const failures = {
  "change-refused": libraryFixture({
    canUndo: true,
    change: Effect.fail(new OrganizationRejected({ message: "A folder with this name already exists" })),
  }),
};
