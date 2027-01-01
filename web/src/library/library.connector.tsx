import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { memo, type ReactNode, type RefObject, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Translate } from "@/i18n/i18n.domain.ts";
import { i18n } from "@/i18n/i18n.model.ts";
import { tagLabel } from "@/libraryDiscovery.domain.ts";
import { splitHighlight } from "@/librarySearch.domain.ts";
import { BottomDock } from "@/shell/bottom-dock.frame.tsx";
import { SearchFieldView } from "@/ui/SearchField.view.tsx";
import { ShelfCardView } from "@/ui/ShelfCard.view.tsx";
import { AT_ROOT, folderLabel, toggleTag, withoutFilters } from "./browse.domain.ts";
import { type ShelfCardInput, shelfCardText } from "./card.domain.ts";
import { ContinueReadingView } from "./ContinueReading.view.tsx";
import { DirectoryListView, DirectoryRailView } from "./Directories.view.tsx";
import { FILTER_KIND_LABELS, toolbarBack } from "./discovery.domain.ts";
import {
  books,
  browse,
  continueReading,
  currentDirectory,
  directories,
  directoryById,
  directoryLimit,
  generating,
  loaded,
  openSheet,
  progress,
  searchMatches,
  searchText,
  taxonomy,
  unavailableOffline,
  userLibrary,
} from "./library.model.ts";
import { LocationButtonView } from "./Location.view.tsx";
import { CONTINUE_COLLAPSED, PAGE_SIZE } from "./paging.domain.ts";
import { EmptyShelfView, NoResultsView } from "./SearchResults.view.tsx";
import type { ShelfEntry } from "./shelf.domain.ts";
import { ShelfGridView, ShelfHeadingView, ShowMoreTitlesView } from "./ShelfGrid.view.tsx";
import {
  type ActiveFilter,
  ActiveFiltersView,
  ShelfHeaderView,
  ShelfRegionView,
  ShelfScrollerView,
} from "./ShelfScreen.view.tsx";
import { ShelfToolbarView } from "./ShelfToolbar.view.tsx";
import { useKeyboardInset, useToolbarHeight } from "./use-shelf-insets.ts";
import { useShelfPosition } from "./use-shelf-position.ts";
import { useShelfQuery } from "./use-shelf-query.ts";

/** Opens a book, in one rendition when given, else in the last used one. */
type OpenBook = (slug: string, renditionKind?: string) => void;
/** Goes to a folder (null is the root), leaving search and filters. */
export type Navigate = (directory: string | null) => void;

export interface ShelfConnectorProps {
  readonly onOpen: OpenBook;
  /** On the compact tier the toolbar is the bar of the bottom dock. */
  readonly navbarAtBottom: boolean;
  readonly settings: ReactNode;
  /** The location, organizer and filter sheets. */
  readonly sheets?: ((navigate: Navigate) => ReactNode) | undefined;
  /** The background-work strip, for the dock. */
  readonly syncIndicator?: ReactNode;
  /** The control that returns the given scroller to its top. */
  readonly scrollToTop?: ((scroller: RefObject<HTMLElement | null>) => ReactNode) | undefined;
  /** A row for the dock (what is playing). */
  readonly accessory?: ReactNode;
}

/** The library: a directory browser with global search and a retained reading
 *  position. */
export function ShelfConnector({
  onOpen,
  navbarAtBottom,
  settings,
  sheets,
  syncIndicator,
  scrollToTop,
  accessory,
}: ShelfConnectorProps): ReactNode {
  const theme = useTheme();
  const isPhone = useMediaQuery(theme.breakpoints.down("sm"));
  const railWidth = useMediaQuery("(min-width: 700px)") ? 220 : 0;
  const search = useSearchField(isPhone);
  const setText = useAtomSet(searchText);
  const setBrowse = useAtomSet(browse);
  const navigate: Navigate = (directory) => {
    search.reset();
    setText("");
    setBrowse({ ...AT_ROOT, directory });
  };

  const regionRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  useToolbarHeight(toolbarRef, regionRef);
  useKeyboardInset(regionRef, search.searchInputRef);

  const toolbar = (
    <ShelfToolbar
      toolbarRef={toolbarRef}
      navbarAtBottom={navbarAtBottom}
      railWidth={railWidth}
      isPhone={isPhone}
      search={search}
      navigate={navigate}
      settings={settings}
    />
  );
  return (
    <ShelfRegionView regionRef={regionRef} railWidth={railWidth}>
      {/* On the bottom tier the toolbar is the dock's bar, lifted above the
          on-screen keyboard; on the top tier the dock holds only rows such as
          what is playing. */}
      <BottomDock
        bar={navbarAtBottom ? toolbar : undefined}
        lift={navbarAtBottom ? "var(--lv-kb-inset, 0px)" : "0px"}
        sx={{ left: railWidth }}
      >
        {railWidth > 0 && <DirectoryRail width={railWidth} navigate={navigate} />}
        {!navbarAtBottom && toolbar}
        {sheets?.(navigate)}
        {syncIndicator}
        <ShelfContent
          navbarAtBottom={navbarAtBottom}
          railWidth={railWidth}
          navigate={navigate}
          onOpen={onOpen}
          scrollToTop={scrollToTop}
        />
        {accessory}
      </BottomDock>
    </ShelfRegionView>
  );
}

type SearchFieldState = ReturnType<typeof useSearchField>;

/** Focus and visibility of the search field. */
function useSearchField(isPhone: boolean) {
  const [searchFocused, setSearchFocused] = useState(false);
  const searchEditing = isPhone && searchFocused;
  // Inside a folder on a phone the search field collapses to an icon so the
  // location stays in the row; tapping it opens the field.
  const [searchOpen, setSearchOpen] = useState(false);
  // Keep the native input uncontrolled. iOS WebKit owns marked text while a
  // Chinese/Japanese/Korean IME is composing; feeding every provisional value
  // back through React's `value` prop replaces that marked range and leaves the
  // keyboard showing candidates while the field itself appears frozen.
  const searchInputRef = useRef<HTMLInputElement>(null);
  const dismissSearchKeyboard = (): void => {
    searchInputRef.current?.blur();
  };
  return {
    searchInputRef,
    searchEditing,
    searchOpen,
    dismissSearchKeyboard,
    onFocusChange: (focused: boolean): void => {
      setSearchFocused(focused);
      if (!focused && !searchInputRef.current?.value.trim()) setSearchOpen(false);
    },
    openSearch: (): void => {
      // Focus inside the tap: iOS opens the keyboard only for a focus that
      // happens during the user gesture, so commit the field synchronously.
      flushSync(() => setSearchOpen(true));
      searchInputRef.current?.focus();
    },
    /** Empty and close the field. */
    reset: (): void => {
      setSearchOpen(false);
      dismissSearchKeyboard();
      if (searchInputRef.current) searchInputRef.current.value = "";
    },
  };
}

function ShelfToolbar(
  { toolbarRef, navbarAtBottom, railWidth, isPhone, search, navigate, settings }: {
    readonly toolbarRef: RefObject<HTMLDivElement | null>;
    readonly navbarAtBottom: boolean;
    readonly railWidth: number;
    readonly isPhone: boolean;
    readonly search: SearchFieldState;
    readonly navigate: Navigate;
    readonly settings: ReactNode;
  },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const place = useAtomValue(browse);
  const directory = useAtomValue(currentDirectory);
  const hasBooks = useAtomValue(books, isNotEmpty);
  const setText = useAtomSet(searchText);
  const setSheet = useAtomSet(openSheet);
  const typed = useAtomValue(searchText);
  const { query, shelf } = useShelfQuery();

  const { directory: selected } = place;
  const { searchEditing } = search;
  const searchShown = !isPhone || selected === null || search.searchOpen ||
    typed.trim().length > 0;
  const back = toolbarBack({ query, ...place }, selected, directory?.parent ?? null);
  return (
    <ShelfToolbarView
      toolbarRef={toolbarRef}
      navbarAtBottom={navbarAtBottom}
      railWidth={railWidth}
      compact={isPhone}
      searchEditing={searchEditing}
      labels={{
        back: t("landing.backToDirectory"),
        search: t("landing.searchLibrary"),
        sortFilter: t("landing.sortFilter"),
        sortFilterAction: t("landing.sortFilterAction"),
      }}
      onBack={back ? () => navigate(back.to) : undefined}
      location={(selected === null || !(isPhone && searchShown)) && (
        <LocationButtonView
          label={t("landing.location")}
          name={selected === null ? null : directory?.name ?? ""}
          onOpen={() => setSheet("location")}
        />
      )}
      search={hasBooks && searchShown && (
        <SearchFieldView
          labels={{
            search: t("landing.searchLibrary"),
            clear: t("landing.searchClear"),
            hideKeyboard: t("landing.searchHideKeyboard"),
          }}
          inputRef={search.searchInputRef}
          query={query}
          editing={searchEditing}
          onQuery={setText}
          onFocusChange={search.onFocusChange}
          onEscape={() => navigate(selected)}
          onDismiss={search.dismissSearchKeyboard}
        />
      )}
      onOpenSearch={hasBooks && !searchShown ? search.openSearch : undefined}
      onSortFilter={hasBooks ? () => setSheet("sort-filter") : undefined}
      filterCount={shelf.filterCount}
      settings={settings}
    />
  );
}

const isNotEmpty = (list: readonly unknown[]): boolean => list.length > 0;

function DirectoryRail(
  { width, navigate }: { readonly width: number; readonly navigate: Navigate },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const all = useAtomValue(directories);
  const selected = useAtomValue(browse, (place) => place.directory);
  const limit = useAtomValue(directoryLimit);
  const setLimit = useAtomSet(directoryLimit);
  const setSheet = useAtomSet(openSheet);
  return (
    <DirectoryRailView
      width={width}
      directories={all.slice(0, limit).map(({ id, name, depth, books: inside }) => ({
        id,
        name,
        depth,
        count: inside.length,
      }))}
      selected={selected}
      labels={{
        navigation: t("landing.navigation"),
        root: t("landing.directories"),
        organize: t("landing.organize"),
      }}
      more={all.length > limit
        ? {
          label: t("landing.loadMore", { n: all.length - limit }),
          onPress: () => setLimit((n) => n + PAGE_SIZE),
        }
        : undefined}
      onOpen={navigate}
      onOrganize={() => setSheet("organize")}
    />
  );
}

function ShelfContent(
  { navbarAtBottom, railWidth, navigate, onOpen, scrollToTop }: {
    readonly navbarAtBottom: boolean;
    readonly railWidth: number;
    readonly navigate: Navigate;
    readonly onOpen: OpenBook;
    readonly scrollToTop: ShelfConnectorProps["scrollToTop"];
  },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const { shelf } = useShelfQuery();
  const allBooks = useAtomValue(books);
  const known = useAtomValue(loaded) || allBooks.length > 0;
  const allDirectories = useAtomValue(directories);
  const directory = useAtomValue(currentDirectory);
  const selected = useAtomValue(browse, (place) => place.directory);
  const renderCard = useCards(onOpen);
  const position = useShelfPosition(shelf.positionKey, shelf.listed.length);

  const { atRoot, listed, visible, folders } = shelf;
  const summary = !known
    ? ""
    : atRoot
    ? t("landing.directorySummary", {
      folders: allDirectories.length,
      books: allBooks.length,
    })
    : t("landing.libraryCount", { n: visible.length }) +
      (shelf.hasCloseMatches ? ` · ${t("landing.closeMatches")}` : "");
  return (
    <ShelfScrollerView
      scrollerRef={position.scrollerRef}
      navbarAtBottom={navbarAtBottom}
      railWidth={railWidth}
      onScroll={position.onScroll}
      onTakeOver={position.onTakeOver}
      scrollToTop={scrollToTop?.(position.scrollerRef)}
    >
      <ShelfHeaderView
        title={shelf.searching
          ? t("landing.searchResults")
          : directory?.name ?? t("landing.directories")}
        summary={summary}
        showMark={railWidth === 0 && atRoot}
      />
      <ActiveFilters />
      <ContinueReading shown={atRoot} renderCard={renderCard} />
      <Folders navigate={navigate} />
      {atRoot && listed.length > 0 && allDirectories.length > 0 && (
        <ShelfHeadingView>{t("landing.rootContent")}</ShelfHeadingView>
      )}
      {allBooks.length === 0
        ? known && <EmptyShelfView message={t("landing.noMounts")} />
        : !atRoot && visible.length === 0 && folders.length === 0
        ? (
          <NoResultsView
            message={t("landing.noResults")}
            backLabel={t("landing.backToDirectory")}
            onBack={() => navigate(selected)}
          />
        )
        : (
          <ShelfGridView>
            {listed.slice(0, position.mounted).map((entry) => renderCard(entry))}
          </ShelfGridView>
        )}
      {listed.length > position.page && (
        <ShowMoreTitlesView
          label={t("landing.loadMore", { n: listed.length - position.page })}
          onPress={position.showMore}
        />
      )}
    </ShelfScrollerView>
  );
}

type RenderCard = (entry: ShelfEntry, resumeOnly?: boolean) => ReactNode;

/** Hands each card only its own slice of the shelf state, by reference, so a
 *  memoised card renders again only when something about its title changed. */
function useCards(onOpen: OpenBook): RenderCard {
  const { t } = useAtomValue(i18n);
  const { query, shelf } = useShelfQuery();
  const read = useAtomValue(progress);
  const library = useAtomValue(userLibrary);
  const byId = useAtomValue(directoryById);
  const inProgress = useAtomValue(generating);
  const unavailable = useAtomValue(unavailableOffline);
  const matches = useAtomValue(searchMatches(query));
  return (entry, resumeOnly = false) => {
    const { slug } = entry.book;
    return (
      <ShelfCard
        key={slug}
        entry={entry}
        progress={read[slug]}
        generating={inProgress.has(slug)}
        resumeOnly={resumeOnly}
        folder={folderLabel(library, byId, slug)}
        match={resumeOnly || !shelf.searching ? undefined : matches.get(slug) ?? undefined}
        unavailableOffline={unavailable?.has(slug) ?? false}
        onOpen={onOpen}
        t={t}
      />
    );
  };
}

const ShelfCard = memo(function ShelfCard(
  { onOpen, t, ...input }: ShelfCardInput & {
    readonly onOpen: OpenBook;
    readonly t: Translate;
  },
): ReactNode {
  const { entry, resumeOnly, unavailableOffline: unavailable } = input;
  const { slug } = entry.book;
  const { resumeKind, ...text } = shelfCardText(input, t);
  return (
    <ShelfCardView
      slug={slug}
      {...text}
      resumeOnly={resumeOnly}
      unavailableOffline={unavailable}
      onOpen={() => onOpen(slug, resumeOnly ? resumeKind : undefined)}
      textAction={entry.hasText
        ? { label: t("landing.bookBadge"), onPress: () => onOpen(slug, "text") }
        : undefined}
      audioAction={entry.hasAudio
        ? { label: t("landing.audiobookBadge"), onPress: () => onOpen(slug, "audio") }
        : undefined}
    />
  );
});

function ActiveFilters(): ReactNode {
  const { t } = useAtomValue(i18n);
  const place = useAtomValue(browse);
  const setBrowse = useAtomSet(browse);
  const { byId } = useAtomValue(taxonomy);
  const active: ActiveFilter[] = [...place.tags].map((id) => ({
    id: `tag ${id}`,
    label: byId.get(id)?.label ?? tagLabel(id),
    onRemove: () => setBrowse((now) => toggleTag(now, id)),
  }));
  if (place.reading !== "all") {
    active.push({
      id: "reading",
      label: t(`reading.${place.reading}`),
      onRemove: () => setBrowse((now) => ({ ...now, reading: "all" })),
    });
  }
  if (place.kind !== "all") {
    active.push({
      id: "kind",
      label: t(FILTER_KIND_LABELS[place.kind]),
      onRemove: () => setBrowse((now) => ({ ...now, kind: "all" })),
    });
  }
  if (active.length === 0) return null;
  return (
    <ActiveFiltersView
      filters={active}
      clearLabel={t("landing.clearFilters")}
      onClear={() => setBrowse(withoutFilters)}
    />
  );
}

function ContinueReading(
  { shown, renderCard }: { readonly shown: boolean; readonly renderCard: RenderCard },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const entries = useAtomValue(continueReading);
  const [limit, setLimit] = useState(CONTINUE_COLLAPSED);
  if (!shown || entries.length === 0) return null;
  const expanded = limit > CONTINUE_COLLAPSED;
  return (
    <ContinueReadingView
      heading={t("landing.resume")}
      cards={entries.slice(0, limit).map((entry) => ({
        slug: entry.book.slug,
        card: renderCard(entry, true),
      }))}
      toggle={entries.length > CONTINUE_COLLAPSED
        ? {
          label: expanded
            ? t("landing.showLess")
            : t("landing.showAllContinue", { n: entries.length }),
          onPress: () => setLimit(expanded ? CONTINUE_COLLAPSED : PAGE_SIZE),
        }
        : undefined}
      more={expanded && entries.length > limit
        ? {
          label: t("landing.loadMore", { n: entries.length - limit }),
          onPress: () => setLimit((n) => n + PAGE_SIZE),
        }
        : undefined}
    />
  );
}

function Folders({ navigate }: { readonly navigate: Navigate }): ReactNode {
  const { t } = useAtomValue(i18n);
  const { shelf: { folders, searching } } = useShelfQuery();
  const limit = useAtomValue(directoryLimit);
  const setLimit = useAtomSet(directoryLimit);
  if (folders.length === 0) return null;
  return (
    <DirectoryListView
      label={t("landing.directories")}
      heading={searching ? t("landing.matchingDirectories", { n: folders.length }) : undefined}
      directories={folders.slice(0, limit).map(({ directory, highlights }) => ({
        id: directory.id,
        name: directory.name,
        title: splitHighlight(searching ? directory.path : directory.name, highlights),
        preview: directory.books.slice(0, 3).map((book) => book.label).join(" · "),
        count: directory.books.length,
      }))}
      more={folders.length > limit
        ? {
          label: t("landing.loadMore", { n: folders.length - limit }),
          onPress: () => setLimit((n) => n + PAGE_SIZE),
        }
        : undefined}
      onOpen={navigate}
    />
  );
}
