import type { ReactNode, Ref } from "react";
import { rem, tap } from "@/px";
import { Box, IconButton } from "@mui/material";
import { MyLocation, Tune } from "@mui/icons-material";
import { BarTransport, type BarTransportProps } from "./transport-controls.view.tsx";

/** Read-along follow control for the host reader (audiobook page OR the in-place
 *  text read-aloud). The bar renders the toggle; the host owns the scroll. */
export interface PlaybackFollow {
  readonly following: boolean;
  /** Toggle follow: off→on re-centres on the spoken line, on→off stops following. */
  readonly onToggle: () => void;
}

export interface PlaybackBarViewProps {
  /** Marks the transport for the drawer chrome that must keep it attached. */
  readonly "data-lv-playback-bar": "true";
  readonly rootRef: Ref<HTMLDivElement>;
  /** `row`: everything in one row. `compact`: one control row over a progress
   *  filament. `stacked`: the timeline row over the control row. */
  readonly layout: "row" | "compact" | "stacked";
  /** The bar below owns the home-indicator safe area. */
  readonly navbarAtBottom: boolean;
  readonly transport: BarTransportProps;
  /** The scrubber or filament, or the preparation panel in its place. */
  readonly timeline: ReactNode;
  readonly speed: ReactNode;
  readonly sleep: ReactNode;
  /** Omit to leave the follow slot empty. */
  readonly follow: PlaybackFollow | undefined;
  readonly followLabel: string;
  readonly controlsLabel: string;
  readonly onOpenControls: () => void;
}

/** Transport band top/bottom padding (MUI spacing → ×8px). SAME on both edges so
 *  the controls sit vertically centred (symmetric whitespace). */
const SLAB_PAD_Y = 0.75;

/** A fixed-width slot at either end of a row, so the main cluster stays centred. */
function Ear({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return (
    <Box sx={{ width: 40, flexShrink: 0, display: "flex", justifyContent: "center" }}>
      {children}
    </Box>
  );
}

/** The shared playback transport, one row of the surface's bottom dock. */
export function PlaybackBarView(
  {
    rootRef, layout, navbarAtBottom, transport, timeline, speed, sleep,
    follow, followLabel, controlsLabel, onOpenControls, ...marker
  }: PlaybackBarViewProps,
): React.JSX.Element {
  const followEar = (
    <Ear>
      {follow
        ? (
          <IconButton
            aria-label={followLabel}
            onClick={follow.onToggle}
            aria-pressed={follow.following}
            sx={{
              width: tap(44),
              height: tap(44),
              color: follow.following ? "primary.main" : "text.secondary",
              bgcolor: "transparent",
              boxShadow: "none",
              "&:hover": {
                bgcolor: "transparent",
              },
            }}
          >
            <MyLocation sx={{ fontSize: rem(26) }} />
          </IconButton>
        )
        : <Box sx={{ width: tap(44), height: tap(44) }} />}
    </Ear>
  );
  const controlsEar = (
    <Ear>
      <IconButton
        aria-label={controlsLabel}
        onClick={onOpenControls}
        sx={{ width: tap(44), height: tap(44) }}
        data-testid="playback-controls"
      >
        <Tune />
      </IconButton>
    </Ear>
  );
  const controlRow = (start: ReactNode, end: ReactNode): React.JSX.Element => (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        minHeight: tap(48),
      }}
    >
      {start}
      <BarTransport {...transport} />
      {end}
    </Box>
  );
  return (
    <Box
      {...marker}
      ref={rootRef}
      sx={{
        // The dock is the material; this row only draws its top edge.
        borderTop: 1,
        borderColor: "divider",
        pl: "max(env(safe-area-inset-left, 0px), 12px)",
        pr: "max(env(safe-area-inset-right, 0px), 12px)",
        // Symmetric breathing room; with the bar directly below in the same
        // dock, the bar drops its own top padding instead.
        pt: SLAB_PAD_Y,
        pb: navbarAtBottom
          ? 0
          : `max(calc(env(safe-area-inset-bottom, 0px) - 8px), ${SLAB_PAD_Y * 8}px)`,
      }}
    >
      {layout === "compact" && (
        <>
          {timeline}
          {controlRow(followEar, controlsEar)}
        </>
      )}
      {layout === "row" && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, minHeight: tap(48) }}>
          {followEar}
          <BarTransport {...transport} />
          {timeline}
          <Ear>{speed}</Ear>
          <Ear>{sleep}</Ear>
          {controlsEar}
        </Box>
      )}
      {layout === "stacked" && (
        <>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            {followEar}
            {timeline}
            {controlsEar}
          </Box>
          {controlRow(<Ear>{speed}</Ear>, <Ear>{sleep}</Ear>)}
        </>
      )}
    </Box>
  );
}
