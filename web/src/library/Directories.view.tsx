import { Box, Button, Stack, Typography } from "@mui/material";
import {
  ChevronRight as NextIcon,
  DriveFileMove as OrganizeIcon,
  FolderOutlined as FolderIcon,
} from "@mui/icons-material";
import { rem } from "@/px";
import { BrandMark } from "@/ui/BrandMark.view.tsx";
import { type HighlightSegment, SearchHighlight } from "@/ui/SearchHighlight.view.tsx";
import { ShelfHeadingView } from "./ShelfGrid.view.tsx";

/** Shows the next page of folders. */
export interface MoreDirectories {
  readonly label: string;
  readonly onPress: () => void;
}

export interface DirectoryRow {
  readonly id: string;
  readonly name: string;
  readonly depth: number;
  readonly count: number;
}

export interface DirectoryRailViewProps {
  readonly width: number;
  readonly directories: readonly DirectoryRow[];
  /** The open folder, or null at the root. */
  readonly selected: string | null;
  readonly labels: {
    readonly navigation: string;
    readonly root: string;
    readonly organize: string;
  };
  readonly more?: MoreDirectories | undefined;
  readonly onOpen: (id: string | null) => void;
  readonly onOrganize: () => void;
}

/** The folder tree beside the shelf on wide screens. */
export function DirectoryRailView(
  { width, directories, selected, labels, more, onOpen, onOrganize }: DirectoryRailViewProps,
): React.JSX.Element {
  return (
    <Box
      component="aside"
      sx={{
        position: "absolute",
        top: 0,
        bottom: 0,
        left: 0,
        width,
        p: 1.5,
        pt: "calc(env(safe-area-inset-top, 0px) + 20px)",
        borderRight: 1,
        borderColor: "divider",
        bgcolor: "background.paper",
        overflowY: "auto",
      }}
    >
      <Stack
        direction="row"
        spacing={1}
        alignItems="center"
        sx={{ mb: 3, px: 1 }}
      >
        <BrandMark width={28} height={28} />
        <Typography fontWeight={750}>LiveView</Typography>
      </Stack>
      <Box
        component="nav"
        aria-label={labels.navigation}
        sx={{ display: "flex", flexDirection: "column", gap: 0.25 }}
      >
        <Button
          data-lv-root
          onClick={() => onOpen(null)}
          startIcon={<FolderIcon />}
          aria-current={selected === null ? "page" : undefined}
          sx={{
            justifyContent: "flex-start",
            minHeight: 44,
            mb: 1,
            color: "text.primary",
            bgcolor: selected === null ? "action.selected" : "transparent",
          }}
        >
          {labels.root}
        </Button>
        {directories.map((directory) => (
          <Button
            key={directory.id}
            disableRipple
            data-lv-directory-nav={directory.name}
            onClick={() => onOpen(directory.id)}
            aria-current={selected === directory.id ? "page" : undefined}
            sx={{
              justifyContent: "flex-start",
              gap: 1,
              minHeight: 44,
              px: 1.5,
              pl: 1.5 + Math.min(directory.depth, 6) * 1.5,
              textTransform: "none",
              textAlign: "left",
              color: selected === directory.id ? "primary.main" : "text.secondary",
              bgcolor: selected === directory.id ? "action.selected" : "transparent",
            }}
          >
            <FolderIcon sx={{ fontSize: rem(19), flexShrink: 0 }} />
            <Typography
              variant="body2"
              sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
            >
              {directory.name}
            </Typography>
            <Typography variant="caption">{directory.count}</Typography>
          </Button>
        ))}
        {more && <Button onClick={more.onPress}>{more.label}</Button>}
        <Button
          data-lv-organize
          startIcon={<OrganizeIcon />}
          onClick={onOrganize}
          sx={{ justifyContent: "flex-start", minHeight: 44, mt: 1, color: "text.secondary" }}
        >
          {labels.organize}
        </Button>
      </Box>
    </Box>
  );
}

export interface DirectoryTile {
  readonly id: string;
  readonly name: string;
  /** The name, or the whole path with what a search matched in it. */
  readonly title: readonly HighlightSegment[];
  /** The first few titles inside. */
  readonly preview: string;
  readonly count: number;
}

export interface DirectoryListViewProps {
  readonly label: string;
  /** Shown over folders a search found. */
  readonly heading?: string | undefined;
  readonly directories: readonly DirectoryTile[];
  readonly more?: MoreDirectories | undefined;
  readonly onOpen: (id: string) => void;
}

/** Folders on the shelf. One title line plus one preview line: 24 folders stay
 *  scannable instead of filling three screens. */
export function DirectoryListView(
  { label, heading, directories, more, onOpen }: DirectoryListViewProps,
): React.JSX.Element {
  return (
    <Box
      component="section"
      aria-label={label}
      sx={{ mb: 3 }}
    >
      {heading !== undefined && <ShelfHeadingView>{heading}</ShelfHeadingView>}
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: {
            xs: "minmax(0, 1fr)",
            lg: "repeat(2, minmax(0, 1fr))",
          },
          gap: 1,
        }}
      >
        {directories.map((directory) => (
          <Button
            disableRipple
            key={directory.id}
            data-lv-directory={directory.name}
            data-lv-directory-id={directory.id}
            onClick={() => onOpen(directory.id)}
            sx={{
              minHeight: 64,
              px: 1.5,
              py: 1,
              gap: 1.5,
              border: 1,
              borderColor: "divider",
              borderRadius: "14px",
              bgcolor: "background.paper",
              color: "text.primary",
              textTransform: "none",
              textAlign: "left",
              alignItems: "center",
              justifyContent: "flex-start",
              touchAction: "pan-y",
            }}
          >
            <FolderIcon
              sx={{
                color: "primary.main",
                flexShrink: 0,
                fontSize: rem(26),
              }}
            />
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography
                component="span"
                fontWeight={700}
                sx={{ display: "block", overflowWrap: "anywhere" }}
              >
                <SearchHighlight segments={directory.title} />
              </Typography>
              <Typography
                component="span"
                variant="body2"
                color="text.secondary"
                noWrap
                sx={{ display: "block", mt: 0.25 }}
              >
                {directory.preview}
              </Typography>
            </Box>
            <Typography
              component="span"
              variant="caption"
              color="text.secondary"
              sx={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}
            >
              {directory.count}
            </Typography>
            <NextIcon
              sx={{
                color: "text.secondary",
                fontSize: rem(20),
                flexShrink: 0,
                ml: -0.75,
              }}
            />
          </Button>
        ))}
      </Box>
      {more && (
        <Button
          onClick={more.onPress}
          sx={{ width: "100%", minHeight: 44, mt: 1 }}
        >
          {more.label}
        </Button>
      )}
    </Box>
  );
}
