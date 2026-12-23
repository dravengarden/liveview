// Composes the library screen: hands the app shell's catalog to the Shelf
// service, and fills the slots a Connector may not fill itself.

import { createElement, type ReactNode, type RefObject, useLayoutEffect, useMemo } from "react";
import { ScrollToTopButton } from "@/components/ScrollToTopButton";
import { SyncIndicator } from "@/components/SyncIndicator";
import { useSyncStatus } from "@/syncStore";
import type { Book, BookProgress } from "@/types/content.domain.ts";
import { LibrarySheetsConnector } from "./library-sheets.connector.tsx";
import { type Navigate, ShelfConnector } from "./library.connector.tsx";
import { shelfPort } from "./shelf-port.ts";

export interface LandingProps {
  readonly books: Book[];
  /** Per-book "continue reading" state, keyed by slug; absent ⇒ never opened.
   *  Split by rendition so a text+audio book shows both reading and listening
   *  progress on its card. */
  readonly progress: Record<string, BookProgress>;
  /** Open a book. With no renditionKind it opens in the last-used / default
   *  rendition (a plain card tap); an explicit kind (the cover format switch on
   *  a dual-format book) opens straight into that rendition. */
  readonly onOpen: (slug: string, renditionKind?: string) => void;
  /** The shared SettingsSheet (gear + responsive sheet), placed in the bar. */
  readonly settingsSlot: ReactNode;
  /** On the mobile tier the bookshelf bar drops below the shelf (mobile-browser
   *  style), matching the in-book bar. */
  readonly navbarAtBottom: boolean;
  /** The shelf stays mounted behind an open book; then it shows no strip. */
  readonly isVisible: boolean;
  /** A row for the shelf's bottom dock (what is playing). */
  readonly accessory?: ReactNode;
  /** Offline: books with nothing downloaded, dimmed so readable ones stand
   *  out. Absent online. */
  readonly unavailableOffline?: ReadonlySet<string> | undefined;
}

const sheets = (navigate: Navigate): ReactNode =>
  createElement(LibrarySheetsConnector, { navigate });
const scrollToTop = (targetRef: RefObject<HTMLElement | null>): ReactNode =>
  // Above the dock, which overlays the same area.
  createElement(ScrollToTopButton, { targetRef, bottomLift: "var(--lv-dock-h, 0px)" });

export function Landing({
  books,
  progress,
  onOpen,
  settingsSlot,
  navbarAtBottom,
  isVisible,
  accessory,
  unavailableOffline,
}: LandingProps): ReactNode {
  const { books: tasks } = useSyncStatus();
  const generating = useMemo(
    () => new Set(tasks.filter((book) => book.pending > 0).map((book) => book.slug)),
    [tasks],
  );
  // A layout effect, so the shelf shows the catalog in the paint of the commit
  // that brought it.
  useLayoutEffect(() => {
    shelfPort.publish({ books, progress, generating, unavailableOffline });
  }, [books, progress, generating, unavailableOffline]);
  return createElement(ShelfConnector, {
    onOpen,
    navbarAtBottom,
    settings: settingsSlot,
    sheets,
    scrollToTop,
    syncIndicator: isVisible && createElement(SyncIndicator, { bookSlug: null }),
    accessory,
  });
}
