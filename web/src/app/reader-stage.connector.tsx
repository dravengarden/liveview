import { useAtom, useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { i18n } from "@/i18n/i18n.model.ts";
import {
  goToPlaying,
  nowPlaying,
  onPlayingPage,
  openPath,
  openRendition,
  openSlug,
  readAloud,
  readerLocation,
  readerNavigation,
  readingAloud,
  readingPositions,
} from "@/reader/reader.model.ts";
import { contentsCollapsed, readingLayout } from "@/settings/settings.model.ts";
import { NavShell, type NavShellProps } from "@/shell";
import { useEdgeBackGesture } from "@/shell/edge-back-gesture.ts";
import { useNavbarAtBottom } from "./navbar-position.ts";

export interface AudioPageSlotProps {
  readonly contentMaxWidth: number;
  readonly lineHeight: number;
  readonly navbarAtBottom: boolean;
  readonly onSaveScroll: (path: string, ratio: number) => void;
}

/** What the open book's screen is made of. Keep the functions stable: a new one
 *  renders what it returns. */
export interface ReaderStageConnectorProps {
  readonly title: ReactNode;
  readonly actions: ReactNode;
  readonly settings: ReactNode;
  readonly contents: (pane: {
    readonly visible: boolean;
    readonly persistent: boolean;
    readonly onSelected: () => void;
  }) => ReactNode;
  /** Between the bar and the page. */
  readonly notice: ReactNode;
  readonly textPage: (page: { readonly navbarAtBottom: boolean }) => ReactNode;
  /** The read-along page: its own page with the audio spine in the contents and
   *  a history entry. */
  readonly audioPage: (page: AudioPageSlotProps) => ReactNode;
  /** The background-work strip; it joins the reader's dock, which travels with
   *  the translated surface. */
  readonly syncStatus: (bookSlug: string) => ReactNode;
  readonly nowPlaying: (row: {
    /** The page already shows the transport of this session. */
    readonly hidden: boolean;
    readonly onGoTo: () => void;
  }) => ReactNode;
  /** The playback entry beside the open contents drawer. */
  readonly spatialPlayback: (entry: { readonly onStartCurrent: () => void }) => ReactNode;
}

/** The open book: its page in the navigation shell. */
export function ReaderStageConnector(slots: ReaderStageConnectorProps): ReactNode {
  const { t } = useAtomValue(i18n);
  const { backToLanding } = useAtomValue(readerNavigation);
  const slug = useAtomValue(openSlug);
  const path = useAtomValue(openPath);
  const rendition = useAtomValue(readerLocation, (location) => location.rendition);
  const audio = useAtomValue(openRendition)?.kind === "audio";
  const loaded = useAtomValue(nowPlaying) !== null;
  const playingHere = useAtomValue(onPlayingPage);
  const speaking = useAtomValue(readingAloud);
  const onGoTo = useAtomValue(goToPlaying);
  const onStartCurrent = useAtomValue(readAloud);
  const { save } = useAtomValue(readingPositions);
  const { contentMaxWidth, lineHeight } = useAtomValue(readingLayout);
  const navbarAtBottom = useNavbarAtBottom();
  // Edge swipe back to the shelf (the standalone PWA and the native shell have no
  // browser back gesture).
  useEdgeBackGesture(path !== null, backToLanding);
  if (slug === null) return null;
  return (
    <NavShellConnector
      breakpoint={1000}
      // Contents is a Matrix-style full-height side rail on touch
      // layouts. It is navigation, not a transient bottom sheet.
      mobilePresentation="sidebar"
      navTitle={t("sidebar.contents")}
      backLabel={t("sidebar.bookshelf")}
      onBack={backToLanding}
      // Compact tier: the bar is the last row of the reader's bottom
      // dock, sharing its material with the strip and transport.
      barPosition={navbarAtBottom ? "bottom" : "top"}
      // The translated reader leaves only a narrow trailing rail while
      // Contents is open. Keep one stationary playback entry there even
      // when no player session is loaded yet; the full transport remains
      // inside the reader for the ordinary closed-drawer view.
      spatialAccessory={path && (rendition === "text" || loaded)
        ? slots.spatialPlayback({ onStartCurrent })
        : undefined}
      title={slots.title}
      nav={(api) =>
        slots.contents({
          visible: api.visible,
          persistent: !api.isMobile,
          onSelected: api.closeMobile,
        })}
      actions={slots.actions}
      navigationActions={slots.settings}
    >
      {slots.notice}
      {/* Over the first lines of the page, not over the notice. */}
      {slots.syncStatus(slug)}
      {audio && path
        ? slots.audioPage({ contentMaxWidth, lineHeight, navbarAtBottom, onSaveScroll: save })
        : slots.textPage({ navbarAtBottom })}
      {slots.nowPlaying({ hidden: playingHere || speaking, onGoTo })}
    </NavShellConnector>
  );
}

/** The navigation shell with the kept state of its sidebar. Apart from the stage,
 *  so that collapsing the sidebar does not render the page. */
function NavShellConnector(
  props: Omit<NavShellProps, "collapsed" | "onCollapsedChange">,
): ReactNode {
  const [collapsed, setCollapsed] = useAtom(contentsCollapsed);
  return <NavShell {...props} collapsed={collapsed} onCollapsedChange={setCollapsed} />;
}
