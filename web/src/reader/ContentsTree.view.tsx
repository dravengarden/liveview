import { memo, type ReactNode, type RefCallback, useCallback, useEffect, useRef, useState } from "react";
import {
  alpha,
  Box,
  Collapse,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  ChevronRight as ChevronRightIcon,
  Description as FileIcon,
  ExpandMore as ExpandMoreIcon,
  Folder as FolderIcon,
  FolderOpen as FolderOpenIcon,
  GraphicEq as PlayingIcon,
} from "@mui/icons-material";
import { LIVEVIEW_RADII } from "@/brand";
import type { ContentsNode, RowAudio } from "./contents.domain.ts";

/** A chapter label clamped to two lines, so long titles stay readable without
 *  hover, revealing its full text in a tooltip only when still clipped.
 *  Re-measures on container resize, so it reacts to the draggable sidebar
 *  width. */
function TruncatedLabel({ text }: { text: string }): ReactNode {
  const ref = useRef<HTMLSpanElement>(null);
  const [needsHoverTitle, setNeedsHoverTitle] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = (): void =>
      setNeedsHoverTitle(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);

  const label = (
    <Typography
      ref={ref}
      variant="body2"
      sx={{
        display: "-webkit-box",
        WebkitLineClamp: 2,
        WebkitBoxOrient: "vertical",
        overflow: "hidden",
        overflowWrap: "anywhere",
        minWidth: 0,
      }}
    >
      {text}
    </Typography>
  );

  // Mount the Tooltip only when truncated, so non-clipped rows don't pop a
  // redundant tooltip on hover.
  return needsHoverTitle
    ? (
      <Tooltip title={text} placement="right" enterDelay={400}>
        {label}
      </Tooltip>
    )
    : label;
}

/** Length, state and voice of a chapter's audio. */
function AudioLine(
  { audio, clock }: { audio: RowAudio | null; clock: ReactNode },
): ReactNode {
  if (audio === null) return null;
  return (
    <Typography
      component="span"
      variant="caption"
      sx={{
        display: "block",
        mt: 0.25,
        color: audio.failed ? "error.main" : "text.secondary",
        fontVariantNumeric: "tabular-nums",
        "&&": { fontWeight: 400 },
      }}
    >
      {audio.current && clock}
      {audio.detail}
      {audio.cache && (
        <Box
          component="span"
          data-audio-cache={audio.cache.state}
          sx={{
            display: "inline",
            color: audio.cache.state === "failed"
              ? "error.main"
              : audio.cache.state === "cached"
              ? "text.secondary"
              : "primary.main",
          }}
        >
          {" · "}
          {audio.cache.label}
        </Box>
      )}
    </Typography>
  );
}

interface RowContext {
  /** Titled spine without file icons; see {@link ContentsTreeProps}. */
  readonly bookMode: boolean;
  readonly currentPath: string | null;
  /** The chapter the audio engine is playing in this book. It gets a distinct
   *  marker without becoming the navigation selection. */
  readonly playingPath: string | null;
  readonly expandedPaths: ReadonlySet<string>;
  readonly onSelect: (path: string) => void;
  readonly onToggle: (path: string) => void;
  /** The live clock of the chapter loaded in the engine. Its own element, so a
   *  tick renders it and no row. */
  readonly clock: ReactNode;
}

export interface ContentsRowProps extends RowContext {
  readonly node: ContentsNode;
  readonly level: number;
}

/** One chapter or folder, with everything under an open folder. */
export const ContentsRow = memo(function ContentsRow({
  node,
  level,
  bookMode,
  currentPath,
  playingPath,
  expandedPaths,
  onSelect,
  onToggle,
  clock,
}: ContentsRowProps): ReactNode {
  const isExpanded = expandedPaths.has(node.path);
  const isPlaying = playingPath === node.path;
  // Navigation selection belongs exclusively to the chapter in the reader.
  // Playback is an independent state and uses the trailing equalizer marker;
  // merging both into `selected` makes two rows look simultaneously active.
  const isSelected = currentPath === node.path;
  const handleClick = useCallback(
    () => (node.isDir ? onToggle : onSelect)(node.path),
    [node.isDir, node.path, onSelect, onToggle],
  );

  return (
    <>
      <ListItemButton
        data-lv-offline-unavailable={node.unavailable ? "" : undefined}
        data-path={node.path}
        data-liveview-nav-row
        onClick={handleClick}
        selected={isSelected}
        aria-current={isSelected ? "page" : undefined}
        sx={{
          pl: 1.5 + level * 2,
          pr: 1.5,
          mx: 1,
          my: 0.25,
          borderRadius: `${LIVEVIEW_RADII.control / 2}px`,
          // Taller, finger-friendly rows on touch screens; compact on desktop.
          py: { xs: 0.75, md: 0.5 },
          minHeight: { xs: 44, md: 32 },
          position: "relative",
          opacity: node.unavailable ? 0.45 : 1,
          transition: "background-color 140ms ease, color 140ms ease",
          "&.Mui-selected": {
            bgcolor: (theme) =>
              alpha(
                theme.palette.primary.main,
                theme.palette.mode === "dark" ? 0.12 : 0.065,
              ),
            color: "primary.main",
            "& .MuiTypography-root": { fontWeight: 600 },
            "&:hover": {
              bgcolor: (theme) =>
                alpha(
                  theme.palette.primary.main,
                  theme.palette.mode === "dark" ? 0.16 : 0.09,
                ),
            },
          },
        }}
      >
        {
          /* Expand/collapse affordance: a chevron for dirs, an aligning spacer
            for files so their labels line up with sibling group names. */
        }
        {node.isDir
          ? (
            <ListItemIcon sx={{ minWidth: 24 }}>
              {isExpanded
                ? <ExpandMoreIcon fontSize="medium" />
                : <ChevronRightIcon fontSize="medium" />}
            </ListItemIcon>
          )
          : !bookMode && <ListItemIcon sx={{ minWidth: 24 }} />}
        {
          /* Book mode is a clean reading spine — no folder/file icons. Docs mode
            keeps the filesystem-tree icons. */
        }
        {!bookMode && (
          <ListItemIcon sx={{ minWidth: 28 }}>
            {node.isDir
              ? (
                isExpanded
                  ? <FolderOpenIcon fontSize="medium" color="primary" />
                  : <FolderIcon fontSize="medium" color="primary" />
              )
              : <FileIcon fontSize="medium" color="action" />}
          </ListItemIcon>
        )}
        <ListItemText
          disableTypography
          primary={<TruncatedLabel text={node.label} />}
          // Every chapter keeps the two-line spacing, with or without audio.
          secondary={!node.isDir && <AudioLine audio={node.audio} clock={clock} />}
        />
        {
          /* Now-playing marker: the audiobook reader is a window onto the engine,
            so the list must show WHICH chapter is playing even when `currentPath`
            (the viewed chapter) has drifted off it. */
        }
        {isPlaying && (
          <ListItemIcon sx={{ minWidth: 0, ml: 1 }}>
            <PlayingIcon fontSize="small" color="primary" />
          </ListItemIcon>
        )}
      </ListItemButton>
      {node.isDir && node.children.length > 0 && (
        <Collapse in={isExpanded} timeout="auto" unmountOnExit>
          <List component="div" disablePadding>
            {node.children.map((child) => (
              <ContentsRow
                key={child.path}
                node={child}
                level={level + 1}
                bookMode={bookMode}
                currentPath={currentPath}
                playingPath={playingPath}
                expandedPaths={expandedPaths}
                onSelect={onSelect}
                onToggle={onToggle}
                clock={clock}
              />
            ))}
          </List>
        </Collapse>
      )}
    </>
  );
});

export interface ContentsTreeProps extends RowContext {
  /** "book" mode renders a clean titled spine — no file icons, root folder
   *  already dropped. "docs" mode renders the raw filesystem tree with
   *  folder/file icons. */
  readonly bookMode: boolean;
  readonly nodes: readonly ContentsNode[];
  /** Attaches to the scroller around the rows. */
  readonly mountList: RefCallback<HTMLElement>;
  /** Controls above the list. */
  readonly header: ReactNode;
  /** When the book was added and updated; empty hides the footer. */
  readonly stamps: string;
}

/** The contents of a book. The nav body inside NavShell, which owns the
 *  surrounding frame (panel width / drawer / collapse) and the top bar, so this
 *  only fills whatever container NavShell gives it. */
export const ContentsTree = memo(function ContentsTree(
  { nodes, mountList, header, stamps, ...rows }: ContentsTreeProps,
): ReactNode {
  return (
    <Box
      sx={{
        width: "100%",
        height: "100%",
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        backgroundColor: (theme) =>
          `var(--lv-nav-bg, ${theme.palette.background.paper})`,
        color: (theme) => `var(--lv-nav-fg, ${theme.palette.text.primary})`,
      }}
    >
      {header}
      <Box
        ref={mountList}
        sx={{
          flex: 1,
          overflow: "auto",
          // iOS rubber-band + async momentum. This is the navigation pane's real
          // scroller, so keep it independently promoted on touch devices.
          WebkitOverflowScrolling: "touch",
          transform: "translateZ(0)",
          // TemporaryNav publishes any chrome clearance. The conventional
          // header currently needs none at the foot, but retaining the variable
          // keeps this body compatible with other shell presentations.
          pb: "var(--temporary-nav-overlay-clearance, 0px)",
          scrollPaddingBottom: "var(--temporary-nav-overlay-clearance, 0px)",
          // Avoid retaining a second tiled compositor layer while the whole
          // reader surface is being directly manipulated by the spatial drawer.
          "[data-spatial-drawer-moving] &": { transform: "none" },
        }}
      >
        <List dense disablePadding sx={{ py: 0.75 }}>
          {nodes.map((node) => <ContentsRow key={node.path} node={node} level={0} {...rows} />)}
        </List>
      </Box>

      {stamps && (
        <Box
          sx={{
            flexShrink: 0,
            px: 1.25,
            py: 0.75,
            borderTop: 1,
            borderColor: (theme) =>
              `var(--lv-nav-divider, ${theme.palette.divider})`,
            // Matrix's spatial rail is one continuous material. Deploy
            // timestamps are useful in the persistent desktop sidebar, but
            // become a hard footer seam in the temporary mobile drawer.
            "[data-spatial-drawer] &": { display: "none" },
          }}
        >
          <Typography
            variant="caption"
            sx={{
              display: "block",
              lineHeight: 1.5,
              color: (theme) =>
                `var(--lv-nav-fg-dim, ${theme.palette.text.secondary})`,
            }}
          >
            {stamps}
          </Typography>
        </Box>
      )}
    </Box>
  );
});
