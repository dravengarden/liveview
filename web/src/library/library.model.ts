import { tracked } from "@construct/runtime";
import { Effect, Equal, Option } from "effect";
import { Atom } from "effect/reactivity";
import { AppRuntime } from "@/app-runtime.ts";
import { storeAtom, writableStoreAtom } from "@/app/store-atom.ts";
import { localeDescriptor } from "@/i18n/i18n.domain.ts";
import { I18n } from "@/i18n/i18n.service.ts";
import type { LibraryOperation } from "@/libraryOrganization.domain.ts";
import {
  AT_ROOT,
  breadcrumb,
  type Browse,
  continueShelf,
  offersKinds,
  searchCatalog,
  searchIndexes,
  settleBrowse,
  shelfDirectories,
  type ShelfInput,
  shelfResults,
  shelfTaxonomy,
  tagPreviewCounts,
} from "./browse.domain.ts";
import { sortShelf } from "./discovery.domain.ts";
import { Shelf, ShelfPreferences, UserOrganization } from "./library.service.ts";
import { PAGE_SIZE } from "./paging.domain.ts";
import { shelfEntries } from "./shelf.domain.ts";

// ── What the services hold ───────────────────────────────────────────────────

/** A revalidation often brings the same content in new objects. Keeping the old
 *  ones leaves everything derived from them, and every card, as it was. */
const sameContent = Atom.withEquality(Equal.equals);

export const books = storeAtom("shelf books", Effect.map(Shelf, (s) => s.books)).pipe(sameContent);
export const progress = storeAtom("shelf progress", Effect.map(Shelf, (s) => s.progress)).pipe(
  sameContent,
);
export const generating = storeAtom("generating titles", Effect.map(Shelf, (s) => s.generating))
  .pipe(sameContent);
export const unavailableOffline = storeAtom(
  "titles unavailable offline",
  Effect.map(Shelf, (s) => s.unavailableOffline),
).pipe(sameContent);

export const shelfSort = writableStoreAtom(
  "shelf sort",
  Effect.map(ShelfPreferences, (s) => s.sort),
);
export const shelfGroup = writableStoreAtom(
  "shelf group",
  Effect.map(ShelfPreferences, (s) => s.group),
);
export const collapsedGroups = writableStoreAtom(
  "collapsed shelf groups",
  Effect.map(ShelfPreferences, (s) => s.collapsedGroups),
);

export const userLibrary = storeAtom(
  "user library",
  Effect.map(UserOrganization, (s) => s.library),
);
export const canUndoOrganization = storeAtom(
  "organization undo",
  Effect.map(UserOrganization, (s) => s.canUndo),
);

/** Applies one edit of the folders, or takes the last one back. Its result is
 *  the state of that attempt. */
export const organize = AppRuntime.fn((edit: readonly LibraryOperation[] | "undo") =>
  tracked(
    "organize library",
    Effect.flatMap(UserOrganization, (s) => edit === "undo" ? s.undo : s.change(edit)),
  )
);

// ── The catalog, derived once per change ─────────────────────────────────────

// Names sort by the UI language. Read from the service: a Model cannot import
// another Model.
const language = storeAtom("shelf language", Effect.map(I18n, (s) => s.language));
const locale = Atom.make((get) => localeDescriptor(get(language)).htmlLang);
export const taxonomy = Atom.make((get) => shelfTaxonomy(get(books)));
export const directories = Atom.make((get) =>
  shelfDirectories(get(books), get(userLibrary), get(locale))
);
export const directoryById = Atom.make((get) =>
  new Map(get(directories).map((dir) => [dir.id, dir]))
);
/** One entry per title; kept while the catalog stands, whatever the order. */
const catalog = Atom.make((get) => shelfEntries(get(books)));
const sortedShelf = Atom.make((get) =>
  sortShelf(get(catalog), get(shelfSort), get(progress), get(locale))
);
const indexes = Atom.make((get) => searchIndexes(get(books), get(userLibrary), get(directoryById)));

export const kindsOffered = Atom.make((get) => offersKinds(get(catalog)));
export const continueReading = Atom.make((get) =>
  continueShelf(get(books), get(progress), get(catalog))
);

// ── Where the reader is ──────────────────────────────────────────────────────

/** The selected folder and filters. A refreshed catalog that no longer has one
 *  of them drops it for good. */
export const browse: Atom.Writable<Browse> = Atom.keepAlive(Atom.writable(
  (get): Browse =>
    settleBrowse(
      Option.getOrElse(get.self<Browse>(), () => AT_ROOT),
      get(taxonomy),
      get(directories),
      get(userLibrary) !== null || get(books).length > 0,
    ),
  (ctx, next: Browse) => {
    // Build first, so that a write before the first read still follows the
    // catalog afterwards.
    ctx.get(browse);
    ctx.setSelf(next);
  },
));
export const currentDirectory = Atom.make((get) => {
  const { directory } = get(browse);
  return directory === null ? undefined : get(directoryById).get(directory);
});
export const ancestors = Atom.make((get) =>
  breadcrumb(get(userLibrary), get(currentDirectory), get(browse).directory)
);

/** The committed text of the search field. The shelf follows it at low
 *  priority: pass the deferred value to `results`. */
export const searchText = Atom.keepAlive(Atom.make(""));

export type LibrarySheet = "location" | "organize" | "sort-filter";
export const openSheet = Atom.keepAlive(Atom.make<LibrarySheet | null>(null));

/** Folders listed before "show more", in the rail and on the shelf alike. */
export const directoryLimit = Atom.keepAlive(Atom.make(PAGE_SIZE));

// ── The shelf for a query ────────────────────────────────────────────────────

/** Each title's match. Shared by the shelf, its highlights and facet counts. */
export const searchMatches = Atom.family((query: string) =>
  Atom.make((get) => searchCatalog(get(books), get(indexes), query))
);
const shelfInput = (get: Atom.AtomContext, query: string): ShelfInput => ({
  query,
  browse: get(browse),
  entries: get(sortedShelf),
  directories: get(directories),
  library: get(userLibrary),
  progress: get(progress),
  matches: get(searchMatches(query)),
});
export const results = Atom.family((query: string) =>
  Atom.make((get) => shelfResults(shelfInput(get, query)))
);
export const tagCounts = Atom.family((query: string) =>
  Atom.make((get) => tagPreviewCounts(shelfInput(get, query), get(taxonomy).tags))
);
