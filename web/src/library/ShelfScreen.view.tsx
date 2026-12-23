import type { ReactNode, Ref, UIEventHandler } from "react";
import { Box, Button, Chip, Stack, Typography } from "@mui/material";
import { rem } from "@/px";
import { BrandMark } from "@/ui/BrandMark.view.tsx";

/** Width of the folder rail beside the shelf; 0 while there is none. */
type RailWidth = number;

/** The library's box: the positioning context of the toolbar and dock, and the
 *  host of their published heights and of the rail's width. */
export function ShelfRegionView(
  { regionRef, railWidth, children }: {
    readonly regionRef: Ref<HTMLDivElement>;
    readonly railWidth: RailWidth;
    readonly children: ReactNode;
  },
): React.JSX.Element {
  return (
    <Box
      data-lv-library="true"
      ref={regionRef}
      sx={{
        flex: 1,
        minHeight: 0,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        position: "relative",
        "--lv-rail-w": `${railWidth}px`,
        // The audio generation strip under a top toolbar: its row, filament and
        // border, which the shelf's title must clear.
        "&:has(> [data-lv-sync-strip])": { "--lv-strip-h": `calc(${rem(26)} + 3px)` },
      }}
    >
      {children}
    </Box>
  );
}

export interface ShelfScrollerViewProps {
  readonly scrollerRef: Ref<HTMLDivElement>;
  readonly navbarAtBottom: boolean;
  readonly railWidth: RailWidth;
  readonly onScroll: UIEventHandler<HTMLDivElement>;
  /** A touch or wheel moved the shelf by hand. */
  readonly onTakeOver: () => void;
  /** Floats over the scroller, above the dock. */
  readonly scrollToTop?: ReactNode;
  readonly children: ReactNode;
}

/** The scroll area, with the scroll-to-top control as its sibling so it can sit
 *  absolute above a bottom bar. The scroller is tagged so the status-bar tap
 *  finds it. */
export function ShelfScrollerView({
  scrollerRef,
  navbarAtBottom,
  railWidth,
  onScroll,
  onTakeOver,
  scrollToTop,
  children,
}: ShelfScrollerViewProps): React.JSX.Element {
  return (
    <Box
      sx={{
        ml: railWidth ? `${railWidth}px` : 0,
        order: navbarAtBottom ? 1 : 0,
        position: "relative",
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <Box
        ref={scrollerRef}
        data-lv-scroller="shelf"
        onTouchStart={onTakeOver}
        onWheel={onTakeOver}
        onScroll={onScroll}
        // The toolbar overlays one edge of this scroller (the head on the top
        // tier, the foot as part of the dock on the bottom tier); reserve that
        // edge so cards clear it yet still scroll under it.
        sx={{
          flex: 1,
          minHeight: 0,
          overflow: "auto",
          px: { xs: 2, md: 3 },
          ...(navbarAtBottom
            ? {
              // Bottom tier: the dock (strip + toolbar, lifted with the
              // keyboard) is at the foot; the shelf reaches the top, so it
              // clears the notch itself.
              pt: "calc(env(safe-area-inset-top, 0px) + 16px)",
              pb: "calc(32px + var(--lv-dock-h, 0px))",
              scrollPaddingTop: "calc(env(safe-area-inset-top, 0px) + 16px)",
              scrollPaddingBottom: "var(--lv-dock-h, 0px)",
            }
            : {
              // Top tier: bar at the head; pad the top by its height, and the
              // strip's while it shows, plus the base breathing room.
              pt: "calc(16px + var(--lv-toolbar-h, 0px) + var(--lv-strip-h, 0px))",
              pb: "calc(48px + var(--lv-dock-h, 0px))",
              scrollPaddingTop: "calc(var(--lv-toolbar-h, 0px) + var(--lv-strip-h, 0px))",
            }),
        }}
      >
        <Box sx={{ width: "100%", maxWidth: 1320, mx: "auto" }}>
          {children}
        </Box>
      </Box>
      {scrollToTop}
    </Box>
  );
}

/** Where you are, and how much is here. */
export function ShelfHeaderView(
  { title, summary, showMark }: {
    readonly title: string;
    readonly summary: string;
    /** The brand mark, where no rail already carries it. */
    readonly showMark: boolean;
  },
): React.JSX.Element {
  return (
    <Stack
      direction="row"
      alignItems="center"
      justifyContent="space-between"
      gap={2}
      sx={{ mb: 2.5 }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Typography
          component="h1"
          sx={{
            fontSize: { xs: rem(28), sm: rem(30) },
            fontWeight: 750,
            letterSpacing: "-0.025em",
            overflowWrap: "anywhere",
          }}
        >
          {title}
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ mt: 0.5 }}
          role="status"
        >
          {summary}
        </Typography>
      </Box>
      {showMark && <BrandMark width={32} height={32} />}
    </Stack>
  );
}

export interface ActiveFilter {
  readonly id: string;
  readonly label: string;
  readonly onRemove: () => void;
}

/** The filters in effect, each removable, above the results. */
export function ActiveFiltersView(
  { filters, clearLabel, onClear }: {
    readonly filters: readonly ActiveFilter[];
    readonly clearLabel: string;
    readonly onClear: () => void;
  },
): React.JSX.Element {
  return (
    <Stack
      direction="row"
      useFlexGap
      gap={0.75}
      sx={{ mb: 2, flexWrap: "wrap" }}
    >
      {filters.map((filter) => (
        <Chip
          key={filter.id}
          size="small"
          label={filter.label}
          onDelete={filter.onRemove}
        />
      ))}
      <Button size="small" onClick={onClear}>
        {clearLabel}
      </Button>
    </Stack>
  );
}
