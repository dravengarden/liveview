import { rem } from "@/px";
import { remoteUrl } from "@/apiBase";
import { useAtom, useAtomMount, useAtomValue } from "@effect/atom-react";
import { useCallback, useMemo } from "react";
import {
  Alert,
  Box,
  CssBaseline,
  IconButton,
  Snackbar,
  ThemeProvider,
  Typography,
} from "@mui/material";
import {
  Close as CloseIcon,
  Headphones as AudiobookIcon,
  RecordVoiceOver as ReadAloudIcon,
} from "@mui/icons-material";
import {
  AudiobookPlayer,
  ChapterPager,
  ContentViewer,
  Landing,
  PlaybackSheet,
  ScrollToTopButton,
  SettingsButton,
  Sidebar,
  SpatialPlaybackPreview,
  SyncIndicator,
} from "@/components";
import { ConnectionConnector } from "@/app/connection.connector.tsx";
import { NowPlayingRow } from "@/components/NowPlayingRow";
import { PlaybackBar } from "@/components/PlaybackBar";
import {
  useFont,
  useNavbarAtBottom,
  useSettings,
  useTheme,
  useWebSocket,
} from "@/hooks";
import { i18n } from "@/i18n/i18n.model.ts";
import { useAutoUpdate } from "@/hooks/useAutoUpdate";
import { useAudioPreloadDriver } from "@/hooks/useAudioPreloadDriver";
import { useBookAudioPreload } from "@/hooks/useBookAudioPreload";
import { useShelfRootRefresh } from "@/hooks/useShelfRootRefresh";
import { useStoredTextPaths } from "@/hooks/useOfflineReading";
import { playbackCommands, playbackTransport } from "@/playback/playback.model.ts";
import type { ContentConnectorProps } from "@/reader/content.connector.tsx";
import { chapterUnavailable, unavailableBooks } from "@/reader/offline.domain.ts";
import {
  books as allBooks,
  engineSession,
  neighbours,
  notice as currentNotice,
  nowPlaying as loadedChapter,
  onPlayingPage as isPlayingPage,
  openBook,
  openBookLabel,
  openChapterLabel,
  openContents,
  openLangs,
  openNarration,
  openRendition,
  openSlug,
  progressBySlug,
  readerCatalog,
  readerChapter,
  readerLocation,
  readerNavigation,
  readerPage,
  readerSession,
  readingAloud,
  readingPositions,
  readsOffline,
} from "@/reader/reader.model.ts";
import { ShortcutsConnector } from "@/reader/shortcuts.connector.tsx";
import { useEdgeBackGesture } from "@/shell/edge-back-gesture";
import { NativeReleaseUpdatePrompt } from "@/shell/native-release-update.connector.tsx";
import { NavShell } from "./shell";
import type { TreeNode } from "@/types/content.domain";

const NATIVE_RELEASE_APP_ID = (
  import.meta.env["VITE_NATIVE_RELEASE_APP_ID"] as string | undefined
)?.trim();
const NATIVE_RELEASE_MANIFEST_URL = (
  import.meta.env["VITE_NATIVE_RELEASE_MANIFEST_URL"] as string | undefined
)?.trim();

/** The read-aloud transport over a text chapter: the same bar as on the
 *  audiobook page, compact so it covers little text. */
const playbackBar: ContentConnectorProps["playbackBar"] = (bar) => <PlaybackBar compact {...bar} />;
const scrollToTop: ContentConnectorProps["scrollToTop"] = (scroller) => (
  <ScrollToTopButton targetRef={scroller} bottomLift="var(--lv-dock-h, 0px)" />
);

/** The composition root: it mounts the sessions and places every surface. */
export function App(): React.JSX.Element {
  useAtomMount(readerSession);
  useAtomMount(engineSession);
  const { t } = useAtomValue(i18n);
  const navigation = useAtomValue(readerNavigation);
  const catalog = useAtomValue(readerCatalog);
  const page = useAtomValue(readerPage);
  const { path: currentPath, lang, rendition } = useAtomValue(readerLocation);
  const activeSlug = useAtomValue(openSlug);
  const activeBook = useAtomValue(openBook);
  const activeRendition = useAtomValue(openRendition);
  const activeTree = useAtomValue(openContents);
  const bookLabel = useAtomValue(openBookLabel);
  const chapterLabel = useAtomValue(openChapterLabel);
  const bookLangs = useAtomValue(openLangs);
  const books = useAtomValue(allBooks);
  const progress = useAtomValue(progressBySlug);
  const { untranslated } = useAtomValue(readerChapter);
  const pager = useAtomValue(neighbours) && <ChapterPager />;
  const { save: saveProgress } = useAtomValue(readingPositions);
  const [notice, setNotice] = useAtom(currentNotice);

  const { muiTheme, variant, mode, setVariant, setMode } = useTheme();
  const { menuBarSettings, setContentMaxWidth, setLineHeight, setFontScale } =
    useSettings();
  const { fontId, setFont } = useFont();
  // On the compact tier with the "bottom" navbar preference, both the in-book
  // NavShell and the bookshelf bar drop to the bottom (mobile-browser style).
  const navbarAtBottom = useNavbarAtBottom();

  // Playback lives above every view, so navigating never stops the audio. The
  // per-sentence state and the clock never render this tree.
  const { playChapter, stop } = useAtomValue(playbackCommands);
  const nowPlaying = useAtomValue(loadedChapter);
  const audioPlaying = useAtomValue(playbackTransport, (transport) => transport.playing);
  const narration = useAtomValue(openNarration);
  const onPlayingPage = useAtomValue(isPlayingPage);
  const readingThisInPlace = useAtomValue(readingAloud);

  // Detect a deploy when the tab returns to the foreground (an iOS home-screen
  // PWA otherwise resumes its frozen page and never picks one up) and raise the
  // blue "new version" banner instead of yanking the page out from under the
  // reader/listener. See connectionStore + app/connection.connector.tsx.
  useAutoUpdate();
  // Drive the offline audio fill from app level, so it runs the moment the app
  // opens (not only while the Settings → Downloads panel is mounted).
  useAudioPreloadDriver();
  useShelfRootRefresh(catalog.refresh);
  useWebSocket({
    onContentUpdate: navigation.applyLive,
    onTreeUpdate: useCallback(
      (forest: TreeNode[]) => catalog.applyTree(forest, activeSlug),
      [catalog, activeSlug],
    ),
  });
  // Edge swipe back to the shelf while reading (standalone PWA and native
  // shell have no browser back gesture).
  useEdgeBackGesture(currentPath !== null, navigation.backToLanding);
  const contentsTree = useBookAudioPreload(
    activeTree, activeSlug, rendition, lang, currentPath, nowPlaying, audioPlaying,
  );

  // Offline (airplane mode, or a network that cannot reach the server) only
  // downloaded chapters open.
  const storedTextPaths = useStoredTextPaths(useAtomValue(readsOffline));
  const isUnavailable = useMemo(
    () => chapterUnavailable(storedTextPaths, { lang, rendition }, activeBook),
    [storedTextPaths, lang, rendition, activeBook],
  );
  const booksUnavailableOffline = useMemo(
    () => unavailableBooks(storedTextPaths, books),
    [storedTextPaths, books],
  );

  // Read aloud the CURRENT text document: hand the engine this chapter on the
  // `text` rendition (units-driven synth server-side) + the text spine as its
  // queue, so the in-place highlight lights up the spoken sentence in the rich
  // reader. One tap starts speaking, and the reader view stays.
  const handleReadAloud = useCallback(() => {
    if (narration) playChapter({ ...narration.chapter, rendition: "text" }, narration.queue, true);
  }, [narration, playChapter]);

  // Navigate to whatever is playing, in its own mode: the audiobook page for an
  // audio rendition, or the text chapter for a read-aloud.
  const goToNowPlaying = useCallback(() => {
    if (!nowPlaying) return;
    const { bookSlug, chapterPath } = nowPlaying;
    if (nowPlaying.rendition === "audio") {
      navigation.openAudiobook(bookSlug, chapterPath, "playing");
    } else navigation.openFile(chapterPath, nowPlaying.lang, nowPlaying.rendition, "playing");
  }, [nowPlaying, navigation]);

  // One settings affordance reused in both chrome contexts (bookshelf header +
  // in-book NavShell actions). The shared SettingsSheet owns the gear and the
  // responsive surface — a bottom sheet on mobile, a dialog on desktop — so we
  // just hand it liveview's settings rows.
  const settingsButton = (
    <SettingsButton
      variant={variant}
      mode={mode}
      fontId={fontId}
      menuBarSettings={menuBarSettings}
      onVariantChange={setVariant}
      onModeChange={setMode}
      onFontChange={setFont}
      onContentMaxWidthChange={setContentMaxWidth}
      onLineHeightChange={setLineHeight}
      onFontScaleChange={setFontScale}
    />
  );

  const langLabel = (code: string): string =>
    bookLangs.find((l) => l.lang === code)?.label ?? code;

  // Whether the active book offers each rendition — gates the two "listen"
  // affordances below.
  const hasAudio = activeBook?.renditions.some((r) => r.kind === "audio") ?? false;
  const hasText = activeBook?.renditions.some((r) => r.kind === "text") ?? false;

  // Two ORTHOGONAL axes, never conflated into one button (the v181 mistake):
  //
  //  🗣 read-aloud — VOICE the current rich-text page in place (TTS + in-place
  //     highlight, the shared <PlaybackBar>). Always means exactly this; never
  //     navigates. Tapping while active stops it. Shown on any text edition, so a
  //     book that ALSO has a curated audiobook can still be read aloud in place.
  //
  //  🎧 audiobook — the EDITION switch text ⇄ curated audiobook page. Only when
  //     the book offers both renditions (the audiobook is a separate spine with
  //     its own audio; switching is navigation, not "voice this page").
  const bookActions = (
    <>
      {
        /* 🗣 Read this page aloud — only on a text edition (it voices the rich
          markdown in place). A dual-rendition book keeps this AND the 🎧 switch
          below, because they're two distinct features. */
      }
      {rendition === "text" && currentPath && hasText && (
        <IconButton
          aria-label={readingThisInPlace
            ? t("audiobook.stopReadAloud")
            : t("audiobook.readAloud")}
          aria-pressed={readingThisInPlace}
          onClick={readingThisInPlace ? stop : handleReadAloud}
          sx={{
            width: 40,
            height: 40,
            color: readingThisInPlace ? "primary.main" : "text.secondary",
          }}
        >
          <ReadAloudIcon sx={{ fontSize: rem(22) }} />
        </IconButton>
      )}
      {
        /* 🎧 Audiobook edition — text ⇄ curated audiobook (same glyph as the
          floating now-playing bubble). Only for books that offer both. Accent
          while you're on the audiobook page. */
      }
      {hasAudio && hasText && currentPath && (
        <IconButton
          aria-label={rendition === "audio"
            ? t("audiobook.read")
            : t("audiobook.open")}
          aria-pressed={rendition === "audio"}
          onClick={() => navigation.switchRendition(rendition === "audio" ? "text" : "audio")}
          sx={{
            width: 40,
            height: 40,
            color: rendition === "audio" ? "primary.main" : "text.secondary",
          }}
        >
          <AudiobookIcon sx={{ fontSize: rem(22) }} />
        </IconButton>
      )}
    </>
  );

  return (
    <ThemeProvider theme={muiTheme}>
      <CssBaseline />
      {
        /* The persistent themed backdrop. Returning from a book unmounts the
            NavShell + its ~900 markdown nodes in one commit; while reading,
            `.markdown-body`'s own opaque background covers the viewport, so
            without a themed colour here the bare body showed through for the
            frame of the swap as a white flash. Painting background.default on
            the always-mounted container means the swap happens over a stable,
            theme-correct surface. */
      }
      <Box
        sx={{
          height: "100dvh",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          bgcolor: "background.default",
        }}
      >
        {
          /* iOS "tap the status bar to scroll to top" gesture. The app scrolls
              an inner overflow container, not the document/window, so the native
              gesture (which only drives the window's scroll view) does nothing
              here. This invisible tap target spans the status-bar / notch strip
              (the safe-area top inset) and, when tapped, scrolls whichever view
              is showing — shelf, book, or audiobook read-along — back to the
              top. It's exactly the inset tall, so off-notch (desktop) it's
              zero-height and catches nothing. Sits just above the app bar so it
              wins over the navbar's notch background, but below the modal sheets
              (settings / now-playing), whose own top strip stays interactive. */
        }
        <Box
          ref={page.statusBarTap}
          aria-hidden
          sx={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            // Span the status-bar strip. On a notched phone the safe-area inset
            // (~47px) is plenty, but a no-notch iPad reports ~0 — leaving NOTHING
            // to tap (the reported "tapping the top does nothing"). Floor it to a
            // real status-bar height so the gesture works there too. ONLY in
            // bottom-navbar mode: in top-navbar mode a fixed strip at this zIndex
            // would shadow the navbar's top edge and eat its button taps. (Desktop
            // is top-navbar, inset 0 → 0-height, unaffected.)
            height: navbarAtBottom
              ? "max(env(safe-area-inset-top, 0px), 24px)"
              : "env(safe-area-inset-top, 0px)",
            zIndex: (t) => t.zIndex.appBar + 1,
            // The tap is wired with NATIVE pointer events (see page.statusBarTap
            // above), NOT React onClick: iOS WKWebView doesn't reliably deliver a
            // synthetic click to this non-interactive div even with cursor:pointer,
            // so the gesture silently no-op'd. cursor:pointer stays as the desktop
            // hover affordance.
            cursor: "pointer",
          }}
        />
        {
          /* Static material strip under the iOS status-bar / Dynamic Island. In the
            native shell (and a standalone PWA) the reader runs full-height with
            the navbar at the bottom, so content scrolls UNDER the status bar. A
            near-opaque strip keeps system chrome legible while content scrolls
            underneath (the
            reader scrollers' matching ::before inset — index.css — clears it at
            rest). `pointer-events:none` so the tap target above still works; only
            shown in bottom-navbar mode (top mode: the NavShell bar owns that
            edge); height collapses to 0 off-device, so it costs nothing there. */
        }
        {navbarAtBottom && (
          <Box
            aria-hidden
            data-lv-status-bar-material
            sx={{
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              height: "env(safe-area-inset-top, 0px)",
              zIndex: (t) => t.zIndex.appBar,
              pointerEvents: "none",
              // Opaque and deliberately unblurred (a 6% tint still let shelf
              // titles ghost behind the clock). A fixed backdrop-filter
              // forces WKWebView to re-rasterize every frame of the scroller
              // underneath it, even though the result is barely visible.
              // The spatial Contents rail extends behind this fixed strip. A
              // physical WKWebView may keep the old compositor raster when only
              // a CSS variable repaints this layer, even though computed styles
              // already expose the new colour. Remove the fixed layer while the
              // drawer is open so the drawer and translated reader each paint
              // their own part of the safe area. Recreate it on close to retain
              // the original near-opaque reading material while scrolling.
              bgcolor: "background.default",
              "html[data-lv-spatial-drawer-open] &": {
                display: "none",
              },
            }}
          />
        )}
        {
          /* Connection / version banner, above everything so it spans the width
              and pushes the view stack + mini-player down when shown. */
        }
        <ConnectionConnector />
        {
          /* The view stack (bookshelf + open book) fills the space above the
              persistent mini-player, which takes its own row below so it pushes
              content up instead of covering it. */
        }
        <Box sx={{ position: "relative", flex: 1, minHeight: 0 }}>
          {
            /* Keep the bookshelf MOUNTED while a book is open so its inner
              scroller retains scrollTop, but remove the hidden tree from layout
              and paint entirely. opacity:0 was visually hidden yet left ~5,200
              DOM nodes, hundreds of SVGs/shadows, and their WebKit backing-store
              resources alive behind every reader page; that GPU/tile pressure
              janked both reader scrolling and any full-screen sheet composite
              on physical iOS. display:none preserves descendant scrollTop (the
              nodes are not unmounted) without retaining those rendering costs.
              On native iOS, nativeNavPop already holds the current-page snapshot
              until the shelf has painted through double-rAF, so re-enabling the
              shelf cannot flash. Desktop renders its content-visibility:auto
              cards synchronously, with off-screen cards still skipped. */
          }
          <Box
            sx={{
              position: "absolute",
              inset: 0,
              display: activeSlug === null ? "flex" : "none",
              flexDirection: "column",
            }}
          >
            <Landing
              isVisible={activeSlug === null}
              books={books}
              progress={progress}
              onOpen={navigation.enterBook}
              settingsSlot={settingsButton}
              navbarAtBottom={navbarAtBottom}
              unavailableOffline={booksUnavailableOffline}
              accessory={
                <NowPlayingRow hidden={activeSlug !== null} onGoTo={goToNowPlaying} />
              }
            />
          </Box>
          {activeSlug !== null && (
            <NavShell
              appKey="liveview"
              breakpoint={1000}
              // Contents is a Matrix-style full-height side rail on touch
              // layouts. It is navigation, not a transient bottom sheet.
              mobilePresentation="sidebar"
              navTitle={t("sidebar.contents")}
              backLabel={t("sidebar.bookshelf")}
              onBack={navigation.backToLanding}
              // Compact tier: the bar is the last row of the reader's bottom
              // dock, sharing its material with the strip and transport.
              barPosition={navbarAtBottom ? "bottom" : "top"}
              // The translated reader leaves only a narrow trailing rail while
              // Contents is open. Keep one stationary playback entry there even
              // when no player session is loaded yet; the full transport remains
              // inside the reader for the ordinary closed-drawer view.
              spatialAccessory={currentPath &&
                  (rendition === "text" || nowPlaying !== null)
                ? (
                  <SpatialPlaybackPreview
                    onStartCurrent={handleReadAloud}
                  />
                )
                : undefined}
              title={
                <Box
                  role="button"
                  tabIndex={0}
                  aria-label={t("app.scrollBottom")}
                  onClick={page.scrollReaderBottom}
                  sx={{
                    minWidth: 0,
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "center",
                  }}
                >
                  {
                    /* Line 1: where you ARE — the current chapter (bold). Line 2:
                      the book it belongs to (muted), shown only when it differs
                      so a doc whose chapter IS the book name doesn't repeat. */
                  }
                  <Typography
                    variant="subtitle2"
                    noWrap
                    color="text.primary"
                    sx={{ fontWeight: 700, lineHeight: 1.25 }}
                  >
                    {chapterLabel || bookLabel}
                  </Typography>
                  {chapterLabel && chapterLabel !== bookLabel && (
                    <Typography
                      variant="caption"
                      noWrap
                      color="text.secondary"
                      sx={{ lineHeight: 1.2 }}
                    >
                      {bookLabel}
                    </Typography>
                  )}
                </Box>
              }
              nav={(api) => (
                <Sidebar
                  tree={contentsTree}
                  visible={api.visible}
                  persistent={!api.isMobile}
                  unavailable={isUnavailable}
                  onSelected={api.closeMobile}
                />
              )}
              actions={bookActions}
              navigationActions={settingsButton}
            >
              {untranslated && (
                <Alert severity="info" square sx={{ py: 0.25 }}>
                  {t("content.untranslated", {
                    lang: langLabel(untranslated.requested),
                    fallback: langLabel(untranslated.shown),
                  })}
                </Alert>
              )}
              {activeRendition?.kind === "audio" && currentPath
                ? (
                  // Audio rendition: the read-along reader, inline in the NavShell
                  // (its own page with the audio spine in the sidebar + history back).
                  <AudiobookPlayer
                    contentMaxWidth={menuBarSettings.contentMaxWidth}
                    lineHeight={menuBarSettings.lineHeight}
                    navbarAtBottom={navbarAtBottom}
                    onSaveScroll={saveProgress}
                    footer={pager}
                  />
                )
                : (
                  <ContentViewer
                    playbackBar={playbackBar}
                    scrollToTop={scrollToTop}
                    navbarAtBottom={navbarAtBottom}
                  />
                )}
              {/* Join the reader's dock (it travels with the translated surface). */}
              <SyncIndicator bookSlug={activeSlug} />
              <NowPlayingRow
                hidden={onPlayingPage || readingThisInPlace}
                onGoTo={goToNowPlaying}
              />
            </NavShell>
          )}
        </Box>
      </Box>
      <ShortcutsConnector />
      <PlaybackSheet
        onGoToNowPlaying={nowPlaying &&
            (currentPath !== nowPlaying.chapterPath ||
              rendition !== nowPlaying.rendition)
          ? goToNowPlaying
          : undefined}
      />
      {NATIVE_RELEASE_APP_ID && NATIVE_RELEASE_MANIFEST_URL && (
        <NativeReleaseUpdatePrompt
          appId={NATIVE_RELEASE_APP_ID}
          manifestUrl={remoteUrl(NATIVE_RELEASE_MANIFEST_URL)}
        />
      )}
      <Snackbar
        open={notice !== null}
        autoHideDuration={3000}
        // MUI close-button pattern: the explicit close action and the
        // auto-hide timeout dismiss; a click-away does NOT, so the toast
        // can't vanish on an unrelated tap mid-read.
        onClose={(_event, reason) => {
          if (reason === "clickaway") return;
          setNotice(null);
        }}
        message={notice && (notice.kind === "synced" ? notice.text : t("audiobook.empty"))}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        // Theme-adaptive surface: MUI's default snackbar is a fixed inverted
        // grey that clashes with sepia/night. Paint it as a themed paper
        // surface (border + elevation to stay distinct) so it matches the
        // bars/cards in every theme.
        ContentProps={{
          sx: {
            bgcolor: "background.paper",
            color: "text.primary",
            border: 1,
            borderColor: "divider",
            boxShadow: 6,
          },
        }}
        action={
          <IconButton
            size="small"
            aria-label="close"
            color="inherit"
            onClick={() => setNotice(null)}
          >
            <CloseIcon fontSize="medium" />
          </IconButton>
        }
      />
    </ThemeProvider>
  );
}
