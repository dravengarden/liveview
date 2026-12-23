import { useMediaQuery, useTheme } from "@mui/material";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { i18n } from "@/i18n/i18n.model.ts";
import type { NowPlaying } from "@/audio/playback.domain.ts";
import { DockPortal } from "@/shell/bottom-dock.frame.tsx";
import { CoverTileView } from "@/ui/CoverTile.view.tsx";
import { useAudioTime } from "./audio-time.ts";
import { useBookCover } from "./book-cover.ts";
import { NowPlayingRowView } from "./now-playing-row.view.tsx";
import { openPlaybackSheet, playbackCommands, playbackTransport } from "./playback.model.ts";
import { SpatialPlaybackPreviewView } from "./spatial-playback-preview.view.tsx";

function CoverTile({ book }: { readonly book: NowPlaying }): ReactNode {
  return <CoverTileView {...useBookCover(book.bookSlug)} size={36} />;
}

/**
 * What is playing, as a row of the current surface's bottom dock: shown while
 * audio plays somewhere the full transport is not (the shelf, another book,
 * another chapter).
 *
 * A paused session is only a resume hint and stays out of the dock, as do
 * surfaces that already show the transport for this session.
 */
export function NowPlayingRowConnector(
  { hidden, onGoTo }: {
    /** The current surface already represents this session. */
    readonly hidden: boolean;
    readonly onGoTo: () => void;
  },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const { nowPlaying, playing, buffering, loading } = useAtomValue(playbackTransport);
  const { togglePlay } = useAtomValue(playbackCommands);
  const openControls = useAtomSet(openPlaybackSheet);
  const shown = nowPlaying !== null && (playing || buffering) && !hidden;
  // Only the visible row follows the ~4 Hz playback clock.
  const { currentTime, duration } = useAudioTime(shown);
  if (!shown || !nowPlaying) return null;
  return (
    <DockPortal slot="accessory">
      <NowPlayingRowView
        cover={<CoverTile book={nowPlaying} />}
        chapterLabel={nowPlaying.chapterLabel}
        bookLabel={nowPlaying.bookLabel}
        percent={duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}
        active={playing || buffering}
        loading={loading}
        labels={{
          region: t("audiobook.nowPlaying"),
          goTo: t("audiobook.goToCurrent"),
          toggle: playing || buffering ? t("audiobook.pause") : t("audiobook.play"),
          controls: t("audiobook.playback"),
        }}
        onGoTo={onGoTo}
        onToggle={togglePlay}
        onOpenControls={() => openControls()}
      />
    </DockPortal>
  );
}

/**
 * Stable playback entry point for the narrow workspace rail left visible by the
 * Matrix-style Contents drawer. The full transport belongs to the translated
 * reader and is necessarily clipped to a few pixels there; this bounded control
 * belongs to the stationary drawer presentation instead.
 *
 * It deliberately exists even before a player session is loaded: the first tap
 * starts the current page, later taps pause/resume the existing session. That
 * keeps OTA reloads, chapter changes, and an explicitly stopped player from
 * turning the drawer's playback area into an unexplained blank strip.
 */
export function SpatialPlaybackPreviewConnector(
  { onStartCurrent }: { readonly onStartCurrent: () => void },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const { nowPlaying, playing, buffering, loading } = useAtomValue(playbackTransport);
  const { togglePlay } = useAtomValue(playbackCommands);
  const loaded = nowPlaying !== null;
  const active = playing || buffering;
  const theme = useTheme();
  const wideRail = useMediaQuery(theme.breakpoints.up("sm"));
  const idleLabel = loaded ? t("audiobook.play") : t("audiobook.readAloud");

  // A tablet leaves enough of the translated reader visible for the complete
  // transport. Keep this control only as its idle-state launcher there, then
  // yield as soon as that transport mounts. Phones always need the compact
  // stationary control because only a 48-64 px rail remains visible.
  if (wideRail && loaded) return null;
  return (
    <SpatialPlaybackPreviewView
      state={loading ? "loading" : active ? "playing" : loaded ? "paused" : "ready"}
      active={active}
      label={loaded && active ? t("audiobook.pause") : idleLabel}
      onClick={loaded ? togglePlay : onStartCurrent}
    />
  );
}
