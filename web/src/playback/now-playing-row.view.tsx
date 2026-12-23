import type { ReactNode } from "react";
import { tap } from "@/px";
import { Box, ButtonBase, IconButton, Typography } from "@mui/material";
import { Tune } from "@mui/icons-material";
import { PlayGlyph } from "./transport-controls.view.tsx";

export interface NowPlayingRowViewProps {
  readonly cover: ReactNode;
  readonly chapterLabel: string;
  readonly bookLabel: string;
  /** Position in the chapter, 0-100. */
  readonly percent: number;
  readonly active: boolean;
  readonly loading: boolean;
  readonly labels: {
    readonly region: string;
    readonly goTo: string;
    readonly toggle: string;
    readonly controls: string;
  };
  readonly onGoTo: () => void;
  readonly onToggle: () => void;
  readonly onOpenControls: () => void;
}

/** What is playing, as a row of a bottom dock: the title leads back to the
 *  playing page, play/pause is one tap, and the last button opens the shared
 *  playback sheet. */
export function NowPlayingRowView(
  { cover, chapterLabel, bookLabel, percent, active, loading, labels, onGoTo, onToggle, onOpenControls }:
    NowPlayingRowViewProps,
): React.JSX.Element {
  return (
    <Box
      data-lv-now-playing
      role="region"
      aria-label={labels.region}
      sx={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        gap: 1,
        minHeight: tap(56),
        pl: "max(env(safe-area-inset-left, 0px), 12px)",
        pr: "max(env(safe-area-inset-right, 0px), 8px)",
        borderTop: 1,
        borderColor: "divider",
      }}
    >
      <Box
        aria-hidden
        // Not `sx`: a new CSS rule per value restyles the whole document.
        style={{ width: `${percent}%` }}
        sx={{ position: "absolute", top: -1, left: 0, height: 2, bgcolor: "primary.main" }}
      />
      <ButtonBase
        onClick={onGoTo}
        aria-label={labels.goTo}
        sx={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 1.25, justifyContent: "flex-start", py: 0.75, textAlign: "left", borderRadius: 1 }}
      >
        {cover}
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2" fontWeight={650} noWrap>{chapterLabel}</Typography>
          <Typography variant="caption" color="text.secondary" noWrap component="div">
            {bookLabel}
          </Typography>
        </Box>
      </ButtonBase>
      <IconButton
        onClick={onToggle}
        color="primary"
        aria-label={labels.toggle}
        sx={{ width: tap(44), height: tap(44) }}
      >
        <PlayGlyph active={active} loading={loading} size={28} spinnerSize={24} />
      </IconButton>
      <IconButton
        aria-label={labels.controls}
        onClick={onOpenControls}
        sx={{ width: tap(44), height: tap(44) }}
      >
        <Tune />
      </IconButton>
    </Box>
  );
}
