import { Box } from "@mui/material";

export interface ProgressFilamentProps {
  /** Seconds. */
  readonly position: number;
  /** Seconds; 0 while unknown. */
  readonly duration: number;
  /** Spoken progress, e.g. "1:02 / 3:45". */
  readonly valueText: string;
}

/** Listening progress as a thin, non-interactive line. Seeking lives in the
 *  playback sheet's full scrubber and on the sentences themselves; a slider
 *  this thin would be below the 40-44 px touch-target floor. */
export function ProgressFilament(
  { position, duration, valueText }: ProgressFilamentProps,
): React.JSX.Element {
  const pct = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
  return (
    <Box
      data-lv-progress-filament
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(position)}
      aria-valuetext={valueText}
      sx={{ flex: 1, height: 3, my: 0.5, borderRadius: 2, bgcolor: "action.hover", overflow: "hidden" }}
    >
      <Box sx={{ height: "100%", width: `${pct}%`, bgcolor: "primary.main", transition: "width .25s linear" }} />
    </Box>
  );
}
