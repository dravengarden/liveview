import type { ReactNode, Ref } from "react";
import { Badge, Box, Button, IconButton } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import {
  ArrowBack as BackIcon,
  Search as SearchIcon,
  Tune as TuneIcon,
} from "@mui/icons-material";

export interface ShelfToolbarViewProps {
  readonly toolbarRef: Ref<HTMLDivElement>;
  /** Bottom tier: the bar of the shelf dock. Otherwise an overlay across the
   *  shelf's head, starting beside the rail. */
  readonly navbarAtBottom: boolean;
  readonly railWidth: number;
  /** The compact phone row: icons instead of labelled buttons. */
  readonly compact: boolean;
  /** The focused phone search owns the whole row. */
  readonly searchEditing: boolean;
  readonly labels: {
    readonly back: string;
    readonly search: string;
    readonly sortFilter: string;
    readonly sortFilterAction: string;
  };
  /** Leave search and filters, else go up a level; absent at the idle root. */
  readonly onBack?: (() => void) | undefined;
  /** Where you are; absent while the phone search field takes its place. */
  readonly location?: ReactNode;
  /** The search field; absent while it is collapsed or there is nothing to search. */
  readonly search?: ReactNode;
  /** Opens the collapsed search field. */
  readonly onOpenSearch?: (() => void) | undefined;
  /** Absent on an empty shelf. */
  readonly onSortFilter?: (() => void) | undefined;
  readonly filterCount: number;
  readonly settings: ReactNode;
}

/** The library's one row of controls: search finds content, the location and
 *  the actions change the view or the library. */
export function ShelfToolbarView({
  toolbarRef,
  navbarAtBottom,
  railWidth,
  compact,
  searchEditing,
  labels,
  onBack,
  location,
  search,
  onOpenSearch,
  onSortFilter,
  filterCount,
  settings,
}: ShelfToolbarViewProps): React.JSX.Element {
  const sortFilterColor = filterCount > 0 ? "primary.main" : "text.secondary";
  return (
    <Box
      ref={toolbarRef}
      sx={{
        ...(navbarAtBottom
          ? { position: "relative" }
          : { position: "absolute", left: railWidth, right: 0, top: 0, zIndex: 6 }),
        borderColor: "divider",
        // Near-opaque, unified with every other chrome bar: cards scrolling
        // under this toolbar must NOT bleed through and clash with the search
        // field + controls. NO backdrop-filter: a blur here re-rasterizes the
        // cards scrolling under it every frame for a result that's invisible at
        // this opacity = scroll jank for nothing. The opaque tint alone hides
        // them.
        bgcolor: "background.default",
        ...(navbarAtBottom
          ? {
            // A hard, edge-to-edge 1px rule looks like a stray line when the
            // shelf has scrolled and there's empty page-bg above the bar.
            // Use a hairline that fades to transparent at both ends so the
            // seam reads as intentional, not a harsh divider.
            "&::before": {
              content: '""',
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              height: "1px",
              background: (t: Theme) =>
                `linear-gradient(to right, transparent, ${t.palette.divider} 18%, ${t.palette.divider} 82%, transparent)`,
            },
            // The home-indicator inset is generous; trim it down (floor 10px)
            // to lift the bar off the very bottom without leaving a dead gap.
            pt: 0.75,
            pb: "max(env(safe-area-inset-bottom, 0px), 10px)",
          }
          : {
            borderBottom: 1,
            pt: "calc(env(safe-area-inset-top, 0px) + 8px)",
          }),
        // Focused phone search is the sole toolbar control, so let it use the
        // whole safe horizontal span. The compact row keeps a little more air
        // around its three separate controls.
        pl: {
          xs: searchEditing ? "max(env(safe-area-inset-left, 0px), 8px)" : 1.5,
          sm: 2.5,
          md: 3,
        },
        pr: {
          xs: searchEditing ? "max(env(safe-area-inset-right, 0px), 8px)" : 1.5,
          sm: 2.5,
          md: 3,
        },
      }}
    >
      <Box
        data-lv-search-editing={searchEditing ? "true" : "false"}
        sx={{
          width: "100%",
          mx: "auto",
          display: "flex",
          alignItems: "center",
          gap: { xs: 0.75, sm: 1 },
          minHeight: 44,
          // Always one row: search, location and actions share it, and phone
          // search editing takes the whole row instead of wrapping.
          flexWrap: "nowrap",
        }}
      >
        {!searchEditing && onBack && (
          <IconButton
            data-lv-directory-back
            aria-label={labels.back}
            onClick={onBack}
            sx={{ width: 44, height: 44, flexShrink: 0 }}
          >
            <BackIcon />
          </IconButton>
        )}
        {!searchEditing && location}
        {!onSortFilter && <Box sx={{ flexGrow: 1 }} />}
        {search}
        {!searchEditing && (
          <Box
            data-lv-shelf-actions
            sx={{
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              gap: { xs: 0.25, sm: 1 },
            }}
          >
            {onOpenSearch && (
              <IconButton
                data-lv-search-open
                aria-label={labels.search}
                onClick={onOpenSearch}
                sx={{ width: 44, height: 44 }}
              >
                <SearchIcon />
              </IconButton>
            )}
            {onSortFilter && (
              <Badge
                color="primary"
                badgeContent={filterCount}
                invisible={filterCount === 0}
                // A hidden badge keeps the last count it showed.
                slotProps={{ badge: { "aria-hidden": filterCount === 0 } }}
                overlap={compact ? "circular" : "rectangular"}
              >
                {compact
                  ? (
                    <IconButton
                      onClick={onSortFilter}
                      aria-label={labels.sortFilter}
                      sx={{ width: 44, height: 44, color: sortFilterColor }}
                    >
                      <TuneIcon />
                    </IconButton>
                  )
                  : (
                    <Button
                      size="small"
                      startIcon={<TuneIcon fontSize="small" />}
                      onClick={onSortFilter}
                      aria-label={labels.sortFilter}
                      sx={{
                        minHeight: 44,
                        px: 1.25,
                        textTransform: "none",
                        color: sortFilterColor,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {labels.sortFilterAction}
                    </Button>
                  )}
              </Badge>
            )}
            {settings}
          </Box>
        )}
      </Box>
    </Box>
  );
}
