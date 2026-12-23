// Where the reader is in the library and what the shelf shows there: folders,
// the discovery narrowing, search results and the Continue section.

import {
  buildLibraryTaxonomy,
  countTagFacetMatches,
  type LibraryTaxonomy,
  type ReadingFilter,
  type TaxonomyTag,
} from "@/libraryDiscovery.domain.ts";
import { libraryDirectories } from "@/libraryDirectories.domain.ts";
import { resumableLibraryBooks } from "@/libraryHome.domain.ts";
import {
  directoryAncestors,
  directoryTree,
  type UserDirectory,
  type UserLibrary,
} from "@/libraryOrganization.domain.ts";
import {
  type BookSearchIndex,
  type BookSearchMatch,
  buildBookSearchIndex,
  buildDirectorySearchIndex,
  compareSearchMatches,
  hasSearchTerms,
  matchBookSearch,
  parseSearchQuery,
  settleApproximateMatches,
  type TextRange,
} from "@/librarySearch.domain.ts";
import type { Book, BookProgress } from "@/types/content.domain.ts";
import {
  activeFilterCount,
  type Discovery,
  discoveryActive,
  type FilterKind,
  matchesKind,
  narrowShelf,
  openedAt,
} from "./discovery.domain.ts";
import type { ShelfEntry } from "./shelf.domain.ts";

/** The selected folder and the filters. The search text is separate: it
 *  changes per keystroke, and the shelf follows it at low priority. */
export interface Browse {
  /** The selected directory, or null at the root. */
  readonly directory: string | null;
  readonly kind: FilterKind;
  readonly reading: ReadingFilter;
  readonly tags: ReadonlySet<string>;
}

export const AT_ROOT: Browse = { directory: null, kind: "all", reading: "all", tags: new Set() };

/** The same place with every filter cleared. */
export const withoutFilters = (browse: Browse): Browse => ({
  ...AT_ROOT,
  directory: browse.directory,
});

export function toggleTag(browse: Browse, id: string): Browse {
  const tags = new Set(browse.tags);
  if (!tags.delete(id)) tags.add(id);
  return { ...browse, tags };
}

/** A folder with every title filed directly in it. */
export interface ShelfDirectory extends UserDirectory {
  readonly depth: number;
  /** Names from the root down, for search and display. */
  readonly path: string;
  readonly books: readonly Book[];
}

export interface Taxonomy extends LibraryTaxonomy {
  readonly byId: ReadonlyMap<string, TaxonomyTag>;
}

export function shelfTaxonomy(books: readonly Book[]): Taxonomy {
  const taxonomy = buildLibraryTaxonomy(books);
  return { ...taxonomy, byId: new Map(taxonomy.tags.map((tag) => [tag.id, tag])) };
}

/** The reader's own folders, or the authored collections until they are known. */
export function shelfDirectories(
  books: Book[],
  library: UserLibrary | null,
  locale: string,
): ShelfDirectory[] {
  if (!library) {
    return libraryDirectories(books, locale).map((dir) => ({
      ...dir,
      id: dir.name,
      parent: null,
      depth: 0,
      path: dir.name,
    }));
  }
  const filed = new Map<string, Book[]>();
  for (const book of books) {
    const id = library.placements[book.slug];
    if (id === undefined) continue;
    const siblings = filed.get(id);
    if (siblings) siblings.push(book);
    else filed.set(id, [book]);
  }
  return directoryTree(library, locale).map((dir) => ({ ...dir, books: filed.get(dir.id) ?? [] }));
}

/** The folder a title is filed in, or null at the root. */
export const directoryOf = (library: UserLibrary | null, book: Book): string | null =>
  library ? library.placements[book.slug] ?? null : book.collection?.trim() || null;

/** The path a card shows; undefined while the authored collection stands in. */
export function folderLabel(
  library: UserLibrary | null,
  byId: ReadonlyMap<string, ShelfDirectory>,
  slug: string,
): string | undefined {
  return library ? byId.get(library.placements[slug] ?? "")?.path ?? "" : undefined;
}

/** The path from the root to a folder, itself included. */
export function breadcrumb(
  library: UserLibrary | null,
  current: ShelfDirectory | undefined,
  selected: string | null,
): { readonly id: string; readonly name: string }[] {
  if (selected === null) return [];
  if (library) return directoryAncestors(library, selected);
  return current ? [{ id: selected, name: current.name }] : [];
}

/** Drop what a refreshed catalog no longer has: a tag nobody carries, or the
 *  selected folder. Otherwise the shelf stays trapped in an impossible filter
 *  or an empty, inaccessible location. */
export function settleBrowse(
  browse: Browse,
  taxonomy: Taxonomy,
  directories: readonly ShelfDirectory[],
  catalogKnown: boolean,
): Browse {
  const staleTag = [...browse.tags].some((id) => !taxonomy.byId.has(id));
  const staleDirectory = catalogKnown && browse.directory !== null &&
    !directories.some((dir) => dir.id === browse.directory);
  if (!staleTag && !staleDirectory) return browse;
  return {
    ...browse,
    directory: staleDirectory ? null : browse.directory,
    tags: staleTag ? new Set([...browse.tags].filter((id) => taxonomy.byId.has(id))) : browse.tags,
  };
}

export type SearchIndexes = ReadonlyMap<string, BookSearchIndex>;

/** Fold every searchable field once per catalog or folder change. A book is
 *  also searchable by the path of the user folder it is filed in. */
export function searchIndexes(
  books: readonly Book[],
  library: UserLibrary | null,
  byId: ReadonlyMap<string, ShelfDirectory>,
): SearchIndexes {
  return new Map(books.map((book) => [
    book.slug,
    buildBookSearchIndex(
      book,
      library ? byId.get(library.placements[book.slug] ?? "")?.path : undefined,
    ),
  ]));
}

export type SearchMatches = ReadonlyMap<string, BookSearchMatch | null>;

/** Match each book exactly once per query. The visible shelf, its highlights
 *  and the facet preview counts share the result. */
export function searchCatalog(
  books: readonly Book[],
  indexes: SearchIndexes,
  query: string,
): SearchMatches {
  const parsed = parseSearchQuery(query);
  const matches = new Map<string, BookSearchMatch | null>();
  for (const book of books) {
    matches.set(book.slug, matchBookSearch(indexes.get(book.slug)!, parsed));
  }
  settleApproximateMatches(matches);
  return matches;
}

export interface ShelfInput {
  readonly query: string;
  readonly browse: Browse;
  /** Every title in shelf order. */
  readonly entries: readonly ShelfEntry[];
  readonly directories: readonly ShelfDirectory[];
  readonly library: UserLibrary | null;
  readonly progress: Record<string, BookProgress>;
  readonly matches: SearchMatches;
}

export interface FolderResult {
  readonly directory: ShelfDirectory;
  /** What a search matched in the path. */
  readonly highlights: readonly TextRange[] | undefined;
}

export interface ShelfResults {
  readonly searching: boolean;
  /** Search or a filter is narrowing the library. */
  readonly discovering: boolean;
  /** Filters (not search) in effect. */
  readonly filterCount: number;
  /** The idle root: folders, Continue and unfiled titles. */
  readonly atRoot: boolean;
  /** Titles after every narrowing control, best match first while searching. */
  readonly visible: readonly ShelfEntry[];
  /** The titles the main list pages through. */
  readonly listed: readonly ShelfEntry[];
  readonly folders: readonly FolderResult[];
  /** A typo-tolerant match is among the results. */
  readonly hasCloseMatches: boolean;
  /** Identifies this list, for its paging and scroll position. */
  readonly positionKey: string;
}

const discoveryOf = ({ query, browse }: ShelfInput): Discovery => ({
  query,
  kind: browse.kind,
  reading: browse.reading,
  tags: browse.tags,
});

const narrow = (input: ShelfInput, discovery: Discovery, withTags: boolean) =>
  narrowShelf(input.entries, discovery, {
    directory: input.browse.directory,
    directoryOf: (book) => directoryOf(input.library, book),
    progress: input.progress,
    matches: input.matches,
  }, withTags);

/** Folders found by the same query grammar, best match first. */
function matchingFolders(directories: readonly ShelfDirectory[], query: string): FolderResult[] {
  const parsed = parseSearchQuery(query);
  if (!hasSearchTerms(parsed)) return [];
  const found: { directory: ShelfDirectory; match: BookSearchMatch }[] = [];
  for (const directory of directories) {
    const match = matchBookSearch(buildDirectorySearchIndex(directory.path), parsed);
    if (match) found.push({ directory, match });
  }
  return found.sort((a, b) => compareSearchMatches(a.match, b.match))
    .map(({ directory, match }) => ({ directory, highlights: match.highlights.directory }));
}

export function shelfResults(input: ShelfInput): ShelfResults {
  const { query, browse, entries, directories, library, progress, matches } = input;
  const discovery = discoveryOf(input);
  const searching = query.trim().length > 0;
  const discovering = discoveryActive(discovery);
  const filterCount = activeFilterCount(discovery);
  const atRoot = browse.directory === null && !discovering;

  // Relevance leads while searching, then what was opened most recently;
  // remaining ties keep the shelf's own (stable) sort order.
  const ranked = narrow(input, discovery, true);
  if (searching) {
    ranked.sort((a, b) =>
      compareSearchMatches(a.match, b.match) ||
      openedAt(progress[b.entry.book.slug]) - openedAt(progress[a.entry.book.slug])
    );
  }
  const visible = ranked.map(({ entry }) => entry);

  return {
    searching,
    discovering,
    filterCount,
    atRoot,
    visible,
    listed: atRoot
      ? entries.filter((entry) => directoryOf(library, entry.book) === null)
      : visible,
    folders: !discovering
      ? directories.filter((dir) => dir.parent === browse.directory)
        .map((directory) => ({ directory, highlights: undefined }))
      : filterCount > 0
      ? []
      : matchingFolders(directories, query),
    hasCloseMatches: visible.some((entry) => matches.get(entry.book.slug)?.approximate),
    positionKey: `${browse.directory ?? ""}\0${query}\0${browse.kind}\0${browse.reading}\0${
      [...browse.tags].sort().join(",")
    }`,
  };
}

/** Disjunctive facet counts preview adding each candidate. Existing choices in
 *  the same facet remain because facet values are ORed; other facets stay as
 *  AND constraints. */
export function tagPreviewCounts(
  input: ShelfInput,
  tags: readonly TaxonomyTag[],
): ReadonlyMap<string, number> {
  const base = narrow(input, discoveryOf(input), false).map(({ entry }) => entry.book);
  return countTagFacetMatches(base, tags, input.browse.tags);
}

/** The kind choice only makes sense when the shelf has both books and docs. */
export const offersKinds = (entries: readonly ShelfEntry[]): boolean =>
  entries.some((entry) => matchesKind(entry, "docs")) &&
  entries.some((entry) => matchesKind(entry, "book"));

/** Every title that can be resumed, most recent first. */
export function continueShelf(
  books: Book[],
  progress: Record<string, BookProgress>,
  entries: readonly ShelfEntry[],
): ShelfEntry[] {
  const bySlug = new Map(entries.map((entry) => [entry.book.slug, entry]));
  return resumableLibraryBooks(books, progress, books.length)
    .map((book) => bySlug.get(book.slug)!);
}
