import { useConstructResult } from "@construct/runtime/react";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Button } from "@mui/material";
import { Cause, Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { i18n } from "@/i18n/i18n.model.ts";
import { facetStartsFolded, tagLabel } from "@/libraryDiscovery.domain.ts";
import { directoryPath, type LibraryOperation } from "@/libraryOrganization.domain.ts";
import { BottomSheet } from "@/shell/bottom-sheet.frame.tsx";
import { toggleTag, withoutFilters } from "./browse.domain.ts";
import { FILTER_KIND_LABELS, FILTER_KINDS, READING_FILTERS } from "./discovery.domain.ts";
import {
  ancestors,
  browse,
  canUndoOrganization,
  currentDirectory,
  directories,
  kindsOffered,
  type LibrarySheet,
  openSheet,
  organize,
  shelfSort,
  tagCounts,
  taxonomy,
  userLibrary,
} from "./library.model.ts";
import { LibraryOrganizerView } from "./LibraryOrganizer.view.tsx";
import { DirectoryBreadcrumbView } from "./Location.view.tsx";
import { PAGE_SIZE } from "./paging.domain.ts";
import { SHELF_SORTS } from "./shelf.domain.ts";
import { type Facet, SortFilterActionsView, SortFilterView } from "./SortFilter.view.tsx";
import { useHeldWhileClosed } from "./use-held-while-closed.ts";
import { useShelfQuery } from "./use-shelf-query.ts";

/** The sheets of the library screen. Each owns its editing state, so opening
 *  one or choosing in it never re-renders the shelf behind it. */
export function LibrarySheetsConnector(
  { navigate }: { readonly navigate: (directory: string | null) => void },
): ReactNode {
  return (
    <>
      <LocationSheet navigate={navigate} />
      <OrganizerSheet />
      <SortFilterSheet />
    </>
  );
}

function useSheet(name: LibrarySheet): { readonly open: boolean; readonly close: () => void } {
  const open = useAtomValue(openSheet, (shown) => shown === name);
  const setSheet = useAtomSet(openSheet);
  return { open, close: () => setSheet((shown) => shown === name ? null : shown) };
}

function LocationSheet(
  { navigate }: { readonly navigate: (directory: string | null) => void },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const { open, close } = useSheet("location");
  const setSheet = useAtomSet(openSheet);
  const path = useAtomValue(ancestors);
  return createPortal(
    <BottomSheet
      open={open}
      onClose={close}
      title={t("landing.location")}
      floatingActions={false}
      actions={<Button onClick={close}>{t("landing.done")}</Button>}
    >
      <DirectoryBreadcrumbView
        labels={{
          location: t("landing.location"),
          root: t("landing.directories"),
          organize: t("landing.organize"),
        }}
        ancestors={path}
        onVisit={(id) => {
          close();
          navigate(id);
        }}
        onOrganize={() => setSheet("organize")}
      />
    </BottomSheet>,
    document.body,
  );
}

function OrganizerSheet(): ReactNode {
  const { t } = useAtomValue(i18n);
  const { open, close } = useSheet("organize");
  const library = useAtomValue(userLibrary);
  const all = useAtomValue(directories);
  const current = useAtomValue(currentDirectory);
  const canUndo = useAtomValue(canUndoOrganization);
  const { shelf: { listed } } = useShelfQuery();
  const attempt = useConstructResult(organize);
  const apply = useAtomSet(organize, { mode: "promiseExit" });
  // Unlocked together with clearing what was submitted: the attempt's own
  // `waiting` ends first, and one frame would offer the same edit again.
  const [busy, setBusy] = useState(false);
  const error = AsyncResult.isFailure(attempt) && !attempt.waiting
    ? Option.match(Cause.findErrorOption(attempt.cause), {
      // Interrupted, and so not known to be made. A defect does not get here:
      // `useConstructResult` throws it.
      onNone: () => t("landing.organizationUnavailable"),
      onSome: (rejected) => rejected.message,
    })
    : "";

  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [name, setName] = useState("");
  const [destination, setDestination] = useState("");
  const [selected, setSelected] = useState<readonly string[]>([]);
  const nameInput = useRef<HTMLInputElement>(null);

  // Retain the sheet's geometry and its closed body. Directory navigation must
  // not reconcile hidden selection controls on each shelf transition; prepare
  // a changed scope after navigation has painted, so the next open reuses its
  // geometry instead of mounting selection rows on the tap frame.
  const scope = useHeldWhileClosed(
    useMemo(
      () => ({ library, all, current, listed, canUndo, busy, error, t }),
      [library, all, current, listed, canUndo, busy, error, t],
    ),
    open,
    100,
  );
  const body = useMemo(() => {
    const { library, all, current, listed, canUndo, busy, error, t } = scope;
    const edit = async (
      change: readonly LibraryOperation[] | "undo",
      onAccepted?: () => void,
    ): Promise<void> => {
      setBusy(true);
      const exit = await apply(change);
      if (Exit.isSuccess(exit)) onAccepted?.();
      setBusy(false);
    };
    return (
      <LibraryOrganizerView
        labels={{
          undo: t("landing.undoOrganization"),
          unavailable: t("landing.organizationUnavailable"),
          name: t("landing.directoryName"),
          create: t("landing.newDirectory"),
          rename: t("landing.renameDirectory"),
          destination: t("landing.moveTo"),
          root: t("landing.directories"),
          moveDirectory: t("landing.moveDirectory"),
          removeDirectory: t("landing.removeDirectory"),
          removeHint: t("landing.removeDirectoryHint"),
          selection: t("landing.moveContent", { n: selected.length }),
          moveSelected: t("landing.moveSelected"),
          selectAll: t("landing.selectAll"),
        }}
        location={current && library
          ? directoryPath(library, current.id)
          : t("landing.directories")}
        available={library !== null}
        busy={busy}
        error={error}
        onUndo={canUndo ? () => void edit("undo") : undefined}
        nameInputRef={nameInput}
        name={name}
        onName={setName}
        onCreate={() => {
          const id = crypto.randomUUID();
          void edit([{ op: "create", id, name, parent: current?.id ?? null }], () => {
            setName("");
            if (nameInput.current) nameInput.current.value = "";
          });
        }}
        directoryActions={current && {
          onRename: () => void edit([{ op: "rename", id: current.id, name }]),
          onMove: () =>
            void edit([{ op: "move_directory", id: current.id, parent: destination || null }]),
          onRemove: () => void edit([{ op: "delete", id: current.id }]),
        }}
        destinations={all.map((dir) => ({
          id: dir.id,
          path: library ? directoryPath(library, dir.id) : dir.name,
        }))}
        destination={destination}
        onDestination={setDestination}
        titles={listed.slice(0, pageSize).map(({ book }) => ({
          slug: book.slug,
          label: book.label,
          selected: selected.includes(book.slug),
        }))}
        selectedCount={selected.length}
        onSelect={(slug, chosen) =>
          setSelected((slugs) => chosen ? [...slugs, slug] : slugs.filter((s) => s !== slug))}
        onSelectAll={() => setSelected(listed.map(({ book }) => book.slug))}
        onMoveSelected={() => {
          const moves = selected.map((slug) => (
            { op: "place", slug, directory: destination || null } as const
          ));
          void edit(moves, () => setSelected([]));
        }}
        more={listed.length > pageSize
          ? {
            label: t("landing.loadMore", { n: listed.length - pageSize }),
            onPress: () => setPageSize((n) => n + PAGE_SIZE),
          }
          : undefined}
      />
    );
  }, [scope, name, destination, selected, pageSize, apply]);

  // Each opening starts from this directory: an empty name and its parent as
  // the move destination.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setName("");
      setDestination(current?.parent ?? "");
    }
  }
  // The name input is uncontrolled; clear it once the sheet is open.
  useEffect(() => {
    if (open && nameInput.current) nameInput.current.value = "";
  }, [open]);

  return createPortal(
    <BottomSheet
      open={open}
      keepMounted
      onClose={close}
      title={t("landing.organize")}
      wide
      floatingActions={false}
      actions={<Button disableRipple onClick={close}>{t("landing.done")}</Button>}
    >
      {body}
    </BottomSheet>,
    document.body,
  );
}

function SortFilterSheet(): ReactNode {
  const { t } = useAtomValue(i18n);
  const { open, close } = useSheet("sort-filter");
  const place = useAtomValue(browse);
  const setBrowse = useAtomSet(browse);
  const sort = useAtomValue(shelfSort);
  const setSort = useAtomSet(shelfSort);
  const { facets, tags, byId } = useAtomValue(taxonomy);
  const { query, shelf } = useShelfQuery();
  const counts = useAtomValue(tagCounts(query));
  const offersKind = useAtomValue(kindsOffered);

  const describeFacet = (facet: { id: string; label: string }): Facet => {
    const own = tags.filter((tag) => tag.facet === facet.id).map((tag) => ({
      id: tag.id,
      label: tag.label,
      selected: place.tags.has(tag.id),
      count: counts.get(tag.id) ?? 0,
    }));
    const chosen = own.filter((tag) => tag.selected).length;
    return {
      id: facet.id,
      label: facet.id === "tags" ? t("landing.tags") : facet.label,
      summary: chosen > 0
        ? t("landing.facetSelected", { n: chosen, total: own.length })
        : String(own.length),
      startsFolded: facetStartsFolded(own.length),
      tags: own,
    };
  };
  return (
    <BottomSheet
      open={open}
      onClose={close}
      title={t("landing.sortFilter")}
      wide
      // This catalog can contain thousands of facet chips. Keep its actions
      // in a real footer so they never obscure the choices being reviewed.
      floatingActions={false}
      actions={
        <SortFilterActionsView
          clearLabel={t("landing.clearFilters")}
          canClear={shelf.filterCount > 0}
          onClear={() => setBrowse(withoutFilters)}
          resultsLabel={t("landing.showResults", { n: shelf.visible.length })}
          onShowResults={close}
        />
      }
    >
      <SortFilterView
        labels={{
          selected: t("landing.selectedFilters"),
          reading: t("landing.readingState"),
          sort: t("landing.sortBy"),
          kind: t("landing.kind"),
          filter: t("landing.filter"),
        }}
        selectedTags={[...place.tags].map((id) => ({
          id,
          label: byId.get(id)?.label ?? tagLabel(id),
        }))}
        facets={facets.map(describeFacet)}
        onToggleTag={(id) => setBrowse((now) => toggleTag(now, id))}
        reading={place.reading}
        readingOptions={READING_FILTERS.map((value) => ({ value, label: t(`reading.${value}`) }))}
        onReading={(reading) => setBrowse((now) => ({ ...now, reading }))}
        sort={sort}
        sortOptions={SHELF_SORTS.map((value) => ({ value, label: t(`sort.${value}`) }))}
        onSort={setSort}
        kind={place.kind}
        kindOptions={offersKind
          ? FILTER_KINDS.map((value) => ({ value, label: t(FILTER_KIND_LABELS[value]) }))
          : undefined}
        onKind={(kind) => setBrowse((now) => ({ ...now, kind }))}
      />
    </BottomSheet>
  );
}
