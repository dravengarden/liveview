import type { RefObject } from "react";
import {
  AccountPromptConnector,
  AccountSettingsConnector,
  SignInGateConnector,
} from "@/account/account.connector.tsx";
import { BackgroundConnector } from "@/app/background.connector.tsx";
import { ConnectionConnector } from "@/app/connection.connector.tsx";
import { FrameConnector, type FrameConnectorProps } from "@/app/frame.connector.tsx";
import { GoToPlayingConnector } from "@/app/go-to-playing.connector.tsx";
import { NativeReleaseConnector } from "@/app/native-release.connector.tsx";
import {
  ReaderStageConnector,
  type ReaderStageConnectorProps,
} from "@/app/reader-stage.connector.tsx";
import { ShelfConnector, type ShelfConnectorProps } from "@/library/library.connector.tsx";
import { LibrarySheetsConnector } from "@/library/library-sheets.connector.tsx";
import {
  NowPlayingRowConnector,
  SpatialPlaybackPreviewConnector,
} from "@/playback/now-playing.connector.tsx";
import {
  AudiobookPlayerConnector,
  PlaybackBarConnector,
  PlaybackSheetConnector,
} from "@/playback/transport.connector.tsx";
import {
  ChapterPagerConnector,
  ContentConnector,
  type ContentConnectorProps,
} from "@/reader/content.connector.tsx";
import { ContentsConnector } from "@/reader/contents.connector.tsx";
import { NoticeConnector } from "@/reader/notice.connector.tsx";
import {
  ReaderActionsConnector,
  ReaderTitleConnector,
  UntranslatedConnector,
} from "@/reader/reader-bar.connector.tsx";
import { ScrollToTopConnector } from "@/reader/scroll-to-top.connector.tsx";
import { ShortcutsConnector } from "@/reader/shortcuts.connector.tsx";
import { SettingsConnector } from "@/settings/settings.connector.tsx";
import { ThemeConnector } from "@/settings/theme.connector.tsx";
import { SyncStatusConnector } from "@/sync/sync.connector.tsx";

// The composition root. A Connector cannot place another one, so this file fills
// every slot, and does nothing else: no state, no effects, no subscriptions. The
// slots are module constants because a new function renders what it returns.

/** Above the dock, which overlays the same area. */
const scrollToTop = (scroller: RefObject<HTMLElement | null>): React.JSX.Element => (
  <ScrollToTopConnector targetRef={scroller} bottomLift="var(--lv-dock-h, 0px)" />
);

/** The read-aloud transport over a text chapter: the same bar as on the
 *  audiobook page, compact so it covers little text. */
const compactBar: ContentConnectorProps["playbackBar"] = (bar) => (
  <PlaybackBarConnector compact {...bar} />
);

const settings = <SettingsConnector account={<AccountSettingsConnector />} />;

const banner = (
  <>
    <ConnectionConnector />
    <AccountPromptConnector />
  </>
);

const librarySheets: ShelfConnectorProps["sheets"] = (navigate) => (
  <LibrarySheetsConnector navigate={navigate} />
);

const shelf: FrameConnectorProps["shelf"] = (
  { shown, navbarAtBottom, onOpen, onGoToPlaying },
) => (
  <SignInGateConnector>
    <ShelfConnector
      onOpen={onOpen}
      navbarAtBottom={navbarAtBottom}
      settings={settings}
      sheets={librarySheets}
      scrollToTop={scrollToTop}
      syncIndicator={shown && <SyncStatusConnector bookSlug={null} />}
      accessory={<NowPlayingRowConnector hidden={!shown} onGoTo={onGoToPlaying} />}
    />
  </SignInGateConnector>
);

const reader: ReaderStageConnectorProps = {
  title: <ReaderTitleConnector />,
  actions: <ReaderActionsConnector />,
  settings,
  contents: (pane) => <ContentsConnector {...pane} />,
  notice: <UntranslatedConnector />,
  textPage: (page) => (
    <ContentConnector {...page} playbackBar={compactBar} scrollToTop={scrollToTop} />
  ),
  audioPage: (page) => (
    <AudiobookPlayerConnector
      {...page}
      footer={<ChapterPagerConnector />}
      scrollToTop={scrollToTop}
    />
  ),
  syncStatus: (bookSlug) => <SyncStatusConnector bookSlug={bookSlug} />,
  nowPlaying: (row) => <NowPlayingRowConnector {...row} />,
  spatialPlayback: (entry) => <SpatialPlaybackPreviewConnector {...entry} />,
};

/** Every surface of the app, in its place. */
export function App(): React.JSX.Element {
  return (
    <ThemeConnector>
      <FrameConnector
        banner={banner}
        shelf={shelf}
        reader={<ReaderStageConnector {...reader} />}
      />
      <ShortcutsConnector />
      <GoToPlayingConnector>
        {(goTo) => <PlaybackSheetConnector onGoToNowPlaying={goTo} />}
      </GoToPlayingConnector>
      <NativeReleaseConnector />
      <NoticeConnector />
      <BackgroundConnector />
    </ThemeConnector>
  );
}
