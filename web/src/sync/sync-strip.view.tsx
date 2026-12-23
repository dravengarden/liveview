import { ExpandMore, GraphicEq } from "@mui/icons-material";
import { Box, LinearProgress, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";
import type { ReactNode } from "react";
import { rem } from "@/px";

export interface SyncStripViewProps {
  readonly label: string;
  /** Accessible name: tapping opens the details. */
  readonly detailsLabel: string;
  /** Undefined on the shelf, where there is no single goal to fill toward. */
  readonly progress: { readonly count: string; readonly pct: number } | undefined;
  /** In the compact tier's bottom dock, instead of under a desktop's header. */
  readonly docked: boolean;
  readonly onOpen: () => void;
}

/** A flat, full-bleed chrome line that appears only while audio is generating.
 *  Deliberately not a floating card: no shadow, no rounded corners, no ring. It
 *  shares the visual language of the reader's reading-progress bar. */
export function SyncStripView(
  { label, detailsLabel, progress, docked, onOpen }: SyncStripViewProps,
): ReactNode {
  const strip = (
    <Box
      role="button"
      tabIndex={0}
      aria-label={detailsLabel}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") onOpen();
      }}
      sx={{
        //   • Compact tier: the top row of the surface's bottom dock, above
        //     the transport and bar (reader) or the toolbar (shelf).
        //   • Desktop: over the head of the content column, under the header,
        //     whose buttons it must not cover. The reader's column begins below
        //     its header; the shelf's toolbar and folder rail overlay the
        //     shelf, which publishes their sizes.
        ...(docked
          ? { position: "relative", borderTop: 1 }
          : {
            position: "absolute",
            top: "var(--lv-toolbar-h, 0px)",
            left: "var(--lv-rail-w, 0px)",
            right: 0,
            borderBottom: 1,
          }),
        zIndex: (th) => th.zIndex.appBar,
        // In the reader this strip is mounted inside the spatial drawer's
        // translated surface, so it slides with the bar and transport
        // during a Contents gesture. Once the drawer settles open only a
        // narrow rail of the reader remains, where a clipped label is noise:
        // fade out, then leave hit-testing and painting (visibility flips
        // after the fade). Closing restores visibility at once and fades in.
        transition: "opacity .18s ease",
        "html[data-lv-spatial-drawer-open] &": {
          opacity: 0,
          visibility: "hidden",
          pointerEvents: "none",
          transition: "opacity .18s ease, visibility 0s linear .18s",
        },
        cursor: "pointer",
        overflow: "hidden", // clip the progress filament to the edges
        color: "text.secondary",
        // Content scrolling UNDER the strip must be cleanly obscured, not
        // bled-through to collide with the label. Docked it overlays the
        // reading content, where even 4% of light body text reads as ghost
        // text under the label, so it is fully opaque there. On desktop it
        // covers the padding above the text, so a tint is enough.
        bgcolor: (th) =>
          docked
            ? th.palette.background.default
            : alpha(th.palette.background.default, 0.92),
        // No backdrop-filter: this status surface overlaps the reader and the
        // shelf, and WKWebView would otherwise re-rasterize the moving page
        // beneath it on every frame.
        borderColor: "divider",
        "@media (hover: hover)": {
          transition: "background-color .15s, opacity .18s ease",
          "&:hover": {
            bgcolor: (th) => alpha(th.palette.background.default, 0.92),
          },
        },
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          px: 1.5,
          // rem (not fixed px) so the whole strip, text and height, scales with
          // the app-wide font-size setting; minHeight so a larger font can't
          // clip the row.
          minHeight: rem(26),
        }}
      >
        {/* A glyph, not a progress indicator: the filament is the only one. */}
        <GraphicEq sx={{ fontSize: rem(14), flexShrink: 0, opacity: 0.7 }} />
        <Typography
          noWrap
          sx={{ flex: 1, fontSize: rem(12), fontWeight: 500, color: "text.secondary" }}
        >
          {label}
        </Typography>
        {progress && (
          <Typography
            sx={{
              fontSize: rem(11),
              color: "text.disabled",
              fontVariantNumeric: "tabular-nums",
              flexShrink: 0,
            }}
          >
            {progress.count}
          </Typography>
        )}
        <ExpandMore sx={{ fontSize: rem(16), flexShrink: 0, opacity: 0.5 }} />
      </Box>
      {/* Determinate toward the book's 100%; an indeterminate shimmer on the
          shelf, so it never claims a false percentage. */}
      {progress
        ? (
          <Box
            // Not `sx`: a new CSS rule per value restyles the whole document.
            style={{ width: `${progress.pct}%` }}
            sx={{
              height: 2,
              bgcolor: "primary.main",
              opacity: 0.8,
              transition: "width .3s ease",
            }}
          />
        )
        : (
          <LinearProgress
            sx={{
              height: 2,
              backgroundColor: "transparent",
              "& .MuiLinearProgress-bar": { backgroundColor: "primary.main", opacity: 0.8 },
            }}
          />
        )}
    </Box>
  );
  // Undocked it needs a place in the column that takes no height, so that it
  // neither moves the text under it nor covers what stands above.
  return docked
    ? strip
    : <Box data-lv-sync-strip="true" sx={{ position: "relative", flexShrink: 0 }}>{strip}</Box>;
}
