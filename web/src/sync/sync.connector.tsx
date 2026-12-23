import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { type ReactNode, useState } from "react";
import { useNavbarAtBottom } from "@/app/navbar-position.ts";
import { i18n } from "@/i18n/i18n.model.ts";
import { DockPortal } from "@/shell/bottom-dock.frame.tsx";
import { useAnyDetentSheetOpen } from "@/shell/detent-sheet-open.ts";
import { DetentSheet } from "@/shell/detent-sheet.frame.tsx";
import { percent } from "./narration.domain.ts";
import { SyncDetailsTitleView, SyncDetailsView } from "./sync-details.view.tsx";
import { SyncStripView } from "./sync-strip.view.tsx";
import {
  narratedBooks,
  narrationStrip,
  nothingToWatch,
  pollNarration,
  prefetching,
  refreshNarration,
} from "./sync.model.ts";

/** Audio generation as an ambient strip, with a sheet of details behind it. It
 *  is scoped to `bookSlug`, or to the whole library on the shelf (null), and
 *  renders nothing while there is nothing to report. */
export function SyncStatusConnector(
  { bookSlug = null }: { readonly bookSlug?: string | null },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const strip = useAtomValue(narrationStrip(bookSlug));
  const docked = useNavbarAtBottom();
  const [open, setOpen] = useState(false);
  // The strip sits at the app bar's z-index and would float over any sheet.
  const anySheetOpen = useAnyDetentSheetOpen();
  useAtomMount(refreshNarration(bookSlug === null ? "shelf" : "reader"));
  useAtomMount(strip || open ? pollNarration : nothingToWatch);
  if (!strip && !open) return null;

  const title = t("sync.title");
  const collapsed = strip && !open && !anySheetOpen && (
    <SyncStripView
      label={t(strip.scope === "book" ? "sync.generatingBook" : "sync.generatingAmbient")}
      detailsLabel={title}
      progress={strip.scope === "book"
        ? { count: `${strip.done}/${strip.total}`, pct: percent(strip.done, strip.total) }
        : undefined}
      docked={docked}
      onOpen={() => setOpen(true)}
    />
  );
  return (
    <>
      {collapsed && docked ? <DockPortal slot="strip">{collapsed}</DockPortal> : collapsed}
      <DetentSheet
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={title}
        frosted
        header={<SyncDetailsTitleView title={title} />}
      >
        <SyncDetailsConnector generating={strip !== undefined} />
      </DetentSheet>
    </>
  );
}

/** Mounted only while the sheet is open, so other books' progress wakes nothing
 *  behind the collapsed strip. */
function SyncDetailsConnector({ generating }: { readonly generating: boolean }): ReactNode {
  const { t } = useAtomValue(i18n);
  const books = useAtomValue(narratedBooks);
  const saving = useAtomValue(prefetching);
  return (
    <SyncDetailsView
      books={books.map(({ slug, done, total, failed }) => ({
        slug,
        count: `${done}/${total}`,
        pct: percent(done, total),
        failed: failed > 0 ? t("sync.failedCount", { n: failed }) : undefined,
      }))}
      prefetching={saving ? t("sync.prefetching") : undefined}
      upToDate={generating || saving ? undefined : t("sync.upToDate")}
      note={t("sync.offlineAuto")}
    />
  );
}
