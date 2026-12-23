import type { SyntheticEvent } from "react";
import { Slider, Typography } from "@mui/material";

export interface ScrubberProps {
  /** Seconds; 0 while the length is unknown. */
  readonly duration: number;
  /** The thumb: the clock, or the finger while it drags. */
  readonly scrub: {
    readonly value: number;
    readonly onChange: (event: Event, value: number | number[]) => void;
    readonly onChangeCommitted: (
      event: SyntheticEvent | Event,
      value: number | number[],
    ) => void;
  };
  readonly label: string;
  readonly elapsedText: string;
  readonly durationText: string;
}

/** The docked transport's timeline. */
export function BarScrubber(
  { duration, scrub, label, elapsedText, durationText }: ScrubberProps,
): React.JSX.Element {
  return (
    <>
      <Typography
        variant="caption"
        sx={{ minWidth: 36, textAlign: "right", fontVariantNumeric: "tabular-nums" }}
      >
        {elapsedText}
      </Typography>
      <Slider
        min={0}
        max={duration || 1}
        value={Math.min(scrub.value, duration || 1)}
        onChange={scrub.onChange}
        onChangeCommitted={scrub.onChangeCommitted}
        disabled={duration === 0}
        aria-label={label}
        sx={{
          flex: 1,
          py: 0.5,
          "& .MuiSlider-thumb": { width: 20, height: 20 },
          "& .MuiSlider-rail, & .MuiSlider-track": { height: 6 },
        }}
      />
      <Typography variant="caption" sx={{ minWidth: 40, fontVariantNumeric: "tabular-nums" }}>
        {durationText}
      </Typography>
    </>
  );
}

/** The playback sheet's timeline. */
export function SheetScrubber(
  { duration, scrub, label, elapsedText, durationText }: ScrubberProps,
): React.JSX.Element {
  return (
    <>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ fontVariantNumeric: "tabular-nums", minWidth: 36 }}
      >
        {elapsedText}
      </Typography>
      <Slider
        size="small"
        min={0}
        max={duration || 0}
        value={Math.min(scrub.value, duration || 0)}
        onChange={scrub.onChange}
        onChangeCommitted={scrub.onChangeCommitted}
        aria-label={label}
        sx={{ flex: 1 }}
      />
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ fontVariantNumeric: "tabular-nums", minWidth: 36, textAlign: "right" }}
      >
        {durationText}
      </Typography>
    </>
  );
}
