import { rem, tap } from "@/px";
import { Box, CircularProgress, IconButton } from "@mui/material";
import { Pause, PlayArrow, SkipNext, SkipPrevious } from "@mui/icons-material";
import { Forward15Icon, Replay15Icon } from "@/ui/Skip15Icons.view.tsx";

export interface TransportControlsProps {
  readonly playing: boolean;
  /** Playback is wanted but waits for data; the button still pauses it. */
  readonly buffering: boolean;
  readonly loading: boolean;
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly labels: {
    readonly previous: string;
    readonly back: string;
    /** Names the action of the next tap: play or pause. */
    readonly toggle: string;
    readonly forward: string;
    readonly next: string;
  };
  readonly onPrevious: () => void;
  readonly onBack: () => void;
  readonly onToggle: () => void;
  readonly onForward: () => void;
  readonly onNext: () => void;
}

/** What the play button of any surface shows. */
export function PlayGlyph(
  { active, loading, size, spinnerSize = size }: {
    /** Playing, or about to: the next tap pauses. */
    readonly active: boolean;
    readonly loading: boolean;
    readonly size: number;
    readonly spinnerSize?: number;
  },
): React.JSX.Element {
  if (loading) return <CircularProgress size={rem(spinnerSize)} color="inherit" />;
  const Icon = active ? Pause : PlayArrow;
  return <Icon sx={{ fontSize: rem(size) }} />;
}

export interface BarTransportProps extends TransportControlsProps {
  /** Accumulated rotation of the skip glyphs, in degrees. */
  readonly turns: { readonly back: number; readonly forward: number };
}

/** The docked transport's buttons. */
export function BarTransport(
  { playing, buffering, loading, canPrev, canNext, labels, turns, ...on }: BarTransportProps,
): React.JSX.Element {
  const skipGlyph = (deg: number) => ({
    fontSize: rem(30),
    transform: `rotate(${deg}deg)`,
    transition: "transform .5s cubic-bezier(.2,.8,.2,1)",
  });
  return (
    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center", gap: rem(2) }}>
      <IconButton
        aria-label={labels.previous}
        onClick={on.onPrevious}
        disabled={!canPrev}
        sx={{ width: tap(44), height: tap(44) }}
      >
        <SkipPrevious sx={{ fontSize: rem(33) }} />
      </IconButton>
      <IconButton
        aria-label={labels.back}
        onClick={on.onBack}
        sx={{ width: tap(44), height: tap(44) }}
      >
        <Replay15Icon sx={skipGlyph(turns.back)} />
      </IconButton>
      <IconButton
        onClick={on.onToggle}
        disabled={loading && !buffering}
        color="primary"
        aria-label={labels.toggle}
        // Unavailable audio looks it, yet stays tappable: Play retries.
        sx={{ width: tap(48), height: tap(48) }}
      >
        <PlayGlyph active={playing || buffering} loading={loading} size={32} />
      </IconButton>
      <IconButton
        aria-label={labels.forward}
        onClick={on.onForward}
        sx={{ width: tap(44), height: tap(44) }}
      >
        <Forward15Icon sx={skipGlyph(turns.forward)} />
      </IconButton>
      <IconButton
        aria-label={labels.next}
        onClick={on.onNext}
        disabled={!canNext}
        sx={{ width: tap(44), height: tap(44) }}
      >
        <SkipNext sx={{ fontSize: rem(33) }} />
      </IconButton>
    </Box>
  );
}

export interface SheetTransportProps extends TransportControlsProps {
  /** The chapter failed to load. */
  readonly failed: boolean;
}

/** The playback sheet's buttons, around one filled play button. */
export function SheetTransport(
  { playing, buffering, loading, failed, canPrev, canNext, labels, ...on }: SheetTransportProps,
): React.JSX.Element {
  return (
    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 1 }}>
      <IconButton
        onClick={on.onPrevious}
        disabled={!canPrev}
        aria-label={labels.previous}
        sx={{ width: tap(48), height: tap(48) }}
      >
        <SkipPrevious sx={{ fontSize: rem(26) }} />
      </IconButton>
      <IconButton
        onClick={on.onBack}
        aria-label={labels.back}
        sx={{ width: tap(48), height: tap(48) }}
      >
        <Replay15Icon sx={{ fontSize: rem(26) }} />
      </IconButton>
      <IconButton
        onClick={on.onToggle}
        aria-label={labels.toggle}
        sx={{
          width: tap(64),
          height: tap(64),
          bgcolor: "primary.main",
          color: "primary.contrastText",
          "&:hover": { bgcolor: "primary.dark" },
          // Offline + not-downloaded (or a load failure): show a DISABLED look
          // rather than a forever-spinning loader. Still tappable to retry — a
          // fresh load clears the error (and succeeds once online / downloaded).
          ...(failed && !loading
            ? { opacity: 0.4, bgcolor: "action.disabledBackground" }
            : {}),
        }}
      >
        <PlayGlyph active={playing || buffering} loading={loading} size={34} />
      </IconButton>
      <IconButton
        onClick={on.onForward}
        aria-label={labels.forward}
        sx={{ width: tap(48), height: tap(48) }}
      >
        <Forward15Icon sx={{ fontSize: rem(26) }} />
      </IconButton>
      <IconButton
        onClick={on.onNext}
        disabled={!canNext}
        aria-label={labels.next}
        sx={{ width: tap(48), height: tap(48) }}
      >
        <SkipNext sx={{ fontSize: rem(26) }} />
      </IconButton>
    </Box>
  );
}
