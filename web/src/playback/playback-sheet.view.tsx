import type { ReactNode } from "react";
import { Box, Button, Typography } from "@mui/material";
import { SheetTransport, type SheetTransportProps } from "./transport-controls.view.tsx";

export interface PlaybackSheetViewProps {
  readonly cover: ReactNode;
  readonly chapterLabel: string;
  readonly bookLabel: string;
  readonly timeline: ReactNode;
  readonly transport: SheetTransportProps;
  readonly speed: ReactNode;
  readonly sleep: ReactNode;
  readonly voicePicker: ReactNode;
  /** Whether the server makes audio for the book. */
  readonly bookAudio: ReactNode;
  /** The expanded audio settings. */
  readonly settings: ReactNode;
  readonly confirmingStop: boolean;
  readonly labels: {
    readonly speed: string;
    readonly sleep: string;
    readonly settings: string;
    readonly goTo: string;
    readonly stop: string;
    readonly cancel: string;
  };
  readonly onToggleSettings: () => void;
  /** Leads to the playing chapter; absent when it is already on screen. */
  readonly onGoTo: (() => void) | undefined;
  readonly onRequestStop: () => void;
  readonly onCancelStop: () => void;
  readonly onStop: () => void;
}

/** A labelled config control (speed / sleep), stacked under a caption so the
 *  bare value chip reads clearly out of the transport's context. */
function Labelled(
  { label, children }: { readonly label: string; readonly children: ReactNode },
): React.JSX.Element {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 0.5 }}>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      {children}
    </Box>
  );
}

/** The content of the ONE portable playback panel: whatever is playing, this
 *  holds the full transport plus the playback configuration. */
export function PlaybackSheetView(
  { labels, onGoTo, ...props }: PlaybackSheetViewProps,
): React.JSX.Element {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5, pb: 1 }}>
      {/* Cover + what's playing */}
      <Box sx={{ display: "flex", gap: 1.5, alignItems: "center" }}>
        {props.cover}
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="subtitle1" fontWeight={700} noWrap>{props.chapterLabel}</Typography>
          <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
            {props.bookLabel}
          </Typography>
        </Box>
      </Box>

      <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>{props.timeline}</Box>

      <SheetTransport {...props.transport} />

      {/* Config: speed + sleep — the two settings the user kept hunting for */}
      <Box sx={{ display: "flex", justifyContent: "space-around", alignItems: "flex-start" }}>
        <Labelled label={labels.speed}>{props.speed}</Labelled>
        <Labelled label={labels.sleep}>{props.sleep}</Labelled>
      </Box>

      {props.voicePicker}
      {props.bookAudio}

      <Button onClick={props.onToggleSettings} data-testid="speech-settings-toggle">{labels.settings}</Button>
      {props.settings}

      {/* Footer: jump-to-current (when away) + stop. Stop drops the now-playing +
          resume position, so it asks first (a stray tap mid-listen shouldn't wipe
          progress). Inline two-step, no nested sheet. */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          mt: 0.5,
        }}
      >
        {onGoTo ? <Button variant="text" onClick={onGoTo}>{labels.goTo}</Button> : <span />}
        {props.confirmingStop
          ? (
            <Box sx={{ display: "flex", gap: 0.5 }}>
              <Button size="small" color="inherit" onClick={props.onCancelStop}>{labels.cancel}</Button>
              <Button size="small" color="error" variant="contained" onClick={props.onStop}>
                {labels.stop}
              </Button>
            </Box>
          )
          : (
            <Button variant="text" color="error" onClick={props.onRequestStop}>{labels.stop}</Button>
          )}
      </Box>
    </Box>
  );
}
