import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  alpha,
  Box,
  Button,
  Collapse,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  ToggleButton,
  ToggleButtonGroup,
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
  MyLocation as LocateIcon,
  UnfoldLess as CollapseAllIcon,
  UnfoldMore as ExpandAllIcon,
} from "@mui/icons-material";
import type { LangInfo, TreeNode } from "@/types/content.domain";
import { LIVEVIEW_RADII } from "@/brand";
import { type Language, useI18n } from "@/i18n";
import { localeDescriptor } from "@/locales/registry.domain";
import {
  centerWithin,
  centredWithin,
  fullyVisibleWithin,
} from "@/scrollWithin";
import { contentsAudio, type ChapterAudioInfo } from "@/audio/contents.domain";
import { contentsPreference } from "@/audio/contents";
import { useAudioPlayer, useAudioTime } from "@/audio/player";
import { audioCacheAvailable, audioPreloader, useAudioCache } from "@/audio/cache";
import type { AudioCacheState } from "@/audio/preload.domain";

function audioTime(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const ContentsVisible = createContext(true);

function CurrentAudioTime(): React.JSX.Element | null {
  const { currentTime, duration } = useAudioTime(useContext(ContentsVisible));
  const { playing, loading, rate } = useAudioPlayer();
  const { t } = useI18n();
  if (!duration || loading) return <>{t("audioCache.loading")}</>;
  return <>{t(playing ? "sidebar.playing" : "sidebar.paused")} · {audioTime(currentTime)} / {audioTime(duration)} · {t("sidebar.remaining", { time: audioTime((duration - currentTime) / rate), rate: String(rate) })}</>;
}

function AudioMetadata({ info, current, cache }: { info: ChapterAudioInfo | undefined; current: boolean; cache: AudioCacheState | undefined }): React.JSX.Element | null {
  const { t } = useI18n();
  if (!info && !current) return null;
  const key = info?.voice.status === "ready" ? "sidebar.audioReady"
    : info?.voice.status === "running" ? "sidebar.generating"
    : info?.voice.status === "queued" ? "sidebar.queued"
    : info?.voice.status === "failed" ? "sidebar.failed" : "sidebar.notGenerated";
  return (
    <Typography component="span" variant="caption" sx={{ display: "block", mt: 0.25, color: info?.voice.status === "failed" ? "error.main" : "text.secondary", fontVariantNumeric: "tabular-nums", "&&": { fontWeight: 400 } }}>
      {current && <CurrentAudioTime />}
      {!current && info && <>{info.seconds !== undefined ? audioTime(info.seconds) : t(key)} · {info.voice.label}</>}
      {current && info && info.voice.status !== "ready" && <>{t(key)} · {info.voice.label}</>}
      {audioCacheAvailable() && info?.voice.status === "ready" && <Box component="span" data-audio-cache={cache ?? "checking"} sx={{ display: "inline", color: cache === "failed" ? "error.main" : cache === "cached" ? "text.secondary" : "primary.main" }}>
        {" · "}{t(`audioCache.${cache ?? "checking"}`)}
      </Box>}
    </Typography>
  );
}

/** A chapter label clamped to two lines, so long titles stay readable without
 *  hover, revealing its full text in a tooltip only when still clipped.
 *  Re-measures on container resize, so it reacts to the draggable sidebar
 *  width. */
function TruncatedLabel({ text }: { text: string }): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  const [overflowed, setOverflowed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = (): void =>
      setOverflowed(el.scrollHeight > el.clientHeight + 1);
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
  return overflowed
    ? (
      <Tooltip title={text} placement="right" enterDelay={400}>
        {label}
      </Tooltip>
    )
    : label;
}

/** Whether no chapter under `node` (or `node` itself) can be opened. */
function nothingReadable(
  node: TreeNode,
  unavailable: (path: string) => boolean,
): boolean {
  if (!node.is_dir) return unavailable(node.path);
  return node.children.length > 0 &&
    node.children.every((child) => nothingReadable(child, unavailable));
}

interface TreeItemProps {
  node: TreeNode;
  level: number;
  /** "book" mode hides file icons and the root folder; see {@link Sidebar}. */
  bookMode: boolean;
  currentPath: string | null;
  /** The chapter the audio engine is playing in this book. It gets a distinct
   *  marker without becoming the navigation selection. */
  playingPath: string | null;
  currentLang: string | undefined;
  expandedPaths: Set<string>;
  /** Offline: whether a chapter is not downloaded (absent when online). */
  unavailable: ((path: string) => boolean) | undefined;
  onSelect: (path: string) => void;
  onToggle: (path: string) => void;
  audioRows: ReadonlyMap<string, ChapterAudioInfo>;
  audioPath: string | null;
  cacheStates: ReadonlyMap<string, AudioCacheState>;
}

const TreeItem = memo(function TreeItemRow({
  node,
  level,
  bookMode,
  currentPath,
  playingPath,
  currentLang,
  expandedPaths,
  unavailable,
  onSelect,
  onToggle,
  audioRows,
  audioPath,
  cacheStates,
}: TreeItemProps): React.JSX.Element {
  const isExpanded = expandedPaths.has(node.path);
  // Still tappable, just visibly out of reach; a folder when nothing in it is.
  const isUnavailable = useMemo(
    () => unavailable !== undefined && nothingReadable(node, unavailable),
    [node, unavailable],
  );
  const isPlaying = playingPath === node.path;
  // Navigation selection belongs exclusively to the chapter in the reader.
  // Playback is an independent state and uses the trailing equalizer marker;
  // merging both into `selected` makes two rows look simultaneously active.
  const isSelected = currentPath === node.path;
  // Book-spine chapters carry per-language titles; show the current edition's,
  // falling back to `name` (the default edition's title) for untranslated
  // chapters and for plain file-tree nodes that have no `titles`.
  const label = (currentLang && node.titles?.[currentLang]) || node.name;

  const handleClick = useCallback(() => {
    if (node.is_dir) {
      onToggle(node.path);
    } else {
      onSelect(node.path);
    }
  }, [node.is_dir, node.path, onSelect, onToggle]);

  return (
    <>
      <ListItemButton
        data-lv-offline-unavailable={isUnavailable ? "" : undefined}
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
          opacity: isUnavailable ? 0.45 : 1,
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
        {node.is_dir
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
            {node.is_dir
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
          primary={<TruncatedLabel text={label} />}
          secondary={!node.is_dir && <AudioMetadata info={audioRows.get(node.path)} current={audioPath === node.path} cache={cacheStates.get(audioRows.get(node.path)?.voice.audio_hash ?? "")} />}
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
      {node.is_dir && node.children.length > 0 && (
        <Collapse in={isExpanded} timeout="auto" unmountOnExit>
          <List component="div" disablePadding>
            {node.children.map((child) => (
              <TreeItem
                key={child.path}
                node={child}
                level={level + 1}
                bookMode={bookMode}
                currentPath={currentPath}
                playingPath={playingPath}
                currentLang={currentLang}
                expandedPaths={expandedPaths}
                unavailable={unavailable}
                onSelect={onSelect}
                onToggle={onToggle}
                audioRows={audioRows}
                audioPath={audioPath}
                cacheStates={cacheStates}
              />
            ))}
          </List>
        </Collapse>
      )}
    </>
  );
});

function collectAllDirPaths(nodes: TreeNode[]): string[] {
  const paths: string[] = [];
  function walk(node: TreeNode): void {
    if (node.is_dir) {
      paths.push(node.path);
      node.children.forEach(walk);
    }
  }
  nodes.forEach(walk);
  return paths;
}

function findParentPaths(nodes: TreeNode[], targetPath: string): string[] {
  const parentPaths: string[] = [];

  function search(node: TreeNode, ancestors: string[]): boolean {
    if (node.path === targetPath) {
      parentPaths.push(...ancestors);
      return true;
    }
    if (node.is_dir) {
      for (const child of node.children) {
        if (search(child, [...ancestors, node.path])) {
          return true;
        }
      }
    }
    return false;
  }

  for (const node of nodes) {
    if (search(node, [])) {
      break;
    }
  }

  return parentPaths;
}

interface SidebarProps {
  bookSlug?: string | undefined;
  rendition?: string;
  visible?: boolean;
  tree: TreeNode[];
  currentPath: string | null;
  /** The chapter the audio engine is playing in the open book (null when none).
   *  The list marks it distinctly without changing the current navigation
   *  selection. */
  playingPath?: string | null;
  /** "book" mode (book.toml-driven) renders a clean titled spine — no file
   *  icons, root folder already dropped upstream. "docs" mode renders the raw
   *  filesystem tree with folder/file icons. */
  bookMode?: boolean;
  langs?: LangInfo[];
  currentLang?: string;
  /** The persistent desktop pane owns this compact heading; temporary mobile
   * navigation gets its labelled back/close header from NavShell instead. */
  showHeader?: boolean;
  onSwitchLang?: (lang: string) => void;
  /** While offline, whether a chapter is not downloaded; such rows are dimmed.
   *  Absent online or when the replica cannot tell. */
  unavailable?: ((path: string) => boolean) | undefined;
  onSelect: (path: string) => void;
  /** Deploy-time stamps (unix ms) of the open book; 0/undefined ⇒ hidden. */
  createdAt?: number | undefined;
  updatedAt?: number | undefined;
}

// The Sidebar is the nav body inside NavShell, which owns the surrounding frame
// (panel width / drawer / collapse) and the top bar (title, settings, launcher,
// the collapse toggle). So this renders only the in-book controls —
// expand/collapse-all, reveal current — plus the language switcher
// and the tree, filling whatever container NavShell gives it.
/** Format a unix-ms deploy stamp as a locale date, or null when unset (0). */
function fmtDate(ms: number | undefined, lang: Language): string | null {
  if (!ms) return null;
  return new Date(ms).toLocaleDateString(localeDescriptor(lang).htmlLang, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function Sidebar({
  bookSlug,
  rendition = "text",
  visible = true,
  tree: initialTree,
  currentPath,
  playingPath = null,
  bookMode = false,
  langs = [],
  currentLang,
  showHeader = true,
  onSwitchLang,
  unavailable,
  onSelect,
  createdAt,
  updatedAt,
}: SidebarProps): React.JSX.Element {
  const { t, lang } = useI18n();
  const tree = initialTree;
  const { nowPlaying } = useAudioPlayer();
  const matchingAudio = nowPlaying !== null && nowPlaying.bookSlug === bookSlug && nowPlaying.rendition === rendition && nowPlaying.lang === currentLang;
  const preference = contentsPreference(bookSlug, rendition, currentLang);
  const audioRows = useMemo(() => contentsAudio(tree, currentLang, preference, matchingAudio ? nowPlaying?.voice : undefined, matchingAudio ? nowPlaying?.chapterPath : undefined), [tree, currentLang, preference, matchingAudio, nowPlaying?.voice, nowPlaying?.chapterPath]);
  const audioPath = matchingAudio ? nowPlaying.chapterPath : null;
  const cacheStates = useAudioCache();
  const cachedChapters = [...audioRows.values()].filter(info => info.voice.audio_hash && cacheStates.get(info.voice.audio_hash) === "cached").length;
  const cacheFailed = [...audioRows.values()].some(info => info.voice.audio_hash && cacheStates.get(info.voice.audio_hash) === "failed");
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const select = useCallback((path: string) => selectRef.current(path), []);
  const allDirPaths = useMemo(() => collectAllDirPaths(tree), [tree]);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() =>
    new Set()
  );
  const listContainerRef = useRef<HTMLDivElement>(null);
  const prevCurrentPathRef = useRef<string | null>(null);
  // What the list highlights + reveals: the playing chapter when audio is going
  // (the reader is a window onto the engine), else the viewed chapter.
  const focusPath = playingPath ?? currentPath;

  // Auto-expand parent directories only when the focused chapter changes, and
  // keep that chapter in view: opening the contents of a long book lands on
  // where you are instead of its first chapter.
  const revealedRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      focusPath && focusPath !== prevCurrentPathRef.current &&
      tree.length > 0
    ) {
      const parentPaths = findParentPaths(tree, focusPath);
      if (parentPaths.length > 0) {
        setExpandedPaths((prev) => {
          const next = new Set(prev);
          for (const p of parentPaths) {
            next.add(p);
          }
          return next;
        });
      }
    }
    prevCurrentPathRef.current = focusPath;
  }, [focusPath, tree]);

  const revealFocus = useCallback(() => {
    if (!focusPath || revealedRef.current === focusPath) return;
    const container = listContainerRef.current;
    const element = container?.querySelector(
      `[data-path="${CSS.escape(focusPath)}"]`,
    );
    // Until the pane is height-constrained and its rows are laid out, nothing
    // can be measured reliably; the resize observer below retries then.
    if (
      !container || !element ||
      container.scrollHeight <= container.clientHeight
    ) {
      return;
    }
    if (showHeader) {
      // The persistent pane is on screen: leave a visible row alone, else glide.
      revealedRef.current = focusPath;
      if (!fullyVisibleWithin(container, element)) {
        centerWithin(container, element);
      }
      return;
    }
    // The temporary drawer is usually closed when the chapter changes: jump the
    // row to the middle, and keep correcting while the list still settles (the
    // resize observer calls back) until it is centred or the reader takes over,
    // so the drawer opens centred on it.
    centerWithin(container, element, "instant");
    if (centredWithin(container, element)) revealedRef.current = focusPath;
  }, [focusPath, showHeader]);

  useEffect(() => {
    // After the expansion above has rendered the row.
    const frame = requestAnimationFrame(revealFocus);
    return () => cancelAnimationFrame(frame);
  }, [revealFocus, tree, expandedPaths]);

  useEffect(() => {
    const container = listContainerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => revealFocus());
    observer.observe(container);
    // The rows can finish laying out (folders animate open) after the pane
    // already has its size.
    if (container.firstElementChild) {
      observer.observe(container.firstElementChild);
    }
    // Once the reader touches the list, it is theirs: stop correcting.
    const yield_ = (): void => {
      revealedRef.current = focusPath;
    };
    const opts = { passive: true } as const;
    container.addEventListener("pointerdown", yield_, opts);
    container.addEventListener("wheel", yield_, opts);
    container.addEventListener("touchstart", yield_, opts);
    return () => {
      observer.disconnect();
      container.removeEventListener("pointerdown", yield_);
      container.removeEventListener("wheel", yield_);
      container.removeEventListener("touchstart", yield_);
    };
  }, [revealFocus, focusPath]);

  const isAllExpanded = allDirPaths.length > 0 &&
    allDirPaths.every((p) => expandedPaths.has(p));

  const handleToggle = useCallback((path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  const handleToggleAll = useCallback(() => {
    if (isAllExpanded) {
      setExpandedPaths(new Set());
    } else {
      setExpandedPaths(new Set(allDirPaths));
    }
  }, [isAllExpanded, allDirPaths]);

  const handleRevealCurrentFile = useCallback(() => {
    if (!focusPath || !listContainerRef.current) return;

    // Expand parent directories
    const parentPaths = findParentPaths(tree, focusPath);
    if (parentPaths.length > 0) {
      setExpandedPaths((prev) => {
        const next = new Set(prev);
        for (const p of parentPaths) {
          next.add(p);
        }
        return next;
      });
    }

    // Scroll to the element after a short delay to allow expansion animation
    setTimeout(() => {
      const container = listContainerRef.current;
      const element = container?.querySelector(
        `[data-path="${CSS.escape(focusPath)}"]`,
      );
      if (container && element) {
        centerWithin(container, element);
      }
    }, 100);
  }, [focusPath, tree]);

  return (
    <ContentsVisible.Provider value={visible}>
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
      {showHeader && (
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            px: 1,
            py: 0.5,
            borderBottom: 1,
            borderColor: (theme) =>
              `var(--lv-nav-divider, ${theme.palette.divider})`,
          }}
        >
          <Typography variant="subtitle2" sx={{ pl: 1, fontWeight: 700 }}>
            {t("sidebar.contents")}
          </Typography>
          <Box sx={{ display: "flex", flexShrink: 0 }}>
            <Tooltip
              title={t(
                isAllExpanded ? "sidebar.collapseAll" : "sidebar.expandAll",
              )}
            >
              <IconButton onClick={handleToggleAll}>
                {isAllExpanded ? <CollapseAllIcon /> : <ExpandAllIcon />}
              </IconButton>
            </Tooltip>
            <Tooltip title={t("sidebar.reveal")}>
              <span>
                <IconButton
                  onClick={handleRevealCurrentFile}
                  disabled={!focusPath}
                >
                  <LocateIcon />
                </IconButton>
              </span>
            </Tooltip>
          </Box>
        </Box>
      )}

      {langs.length > 1 && (
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: showHeader ? "flex-start" : "center",
            gap: showHeader ? 1 : 0,
            px: showHeader ? 1 : 1.5,
            pt: showHeader ? 0.75 : 1.25,
            pb: showHeader ? 0.75 : 1,
            borderBottom: showHeader ? 1 : 0,
            borderColor: (theme) =>
              `var(--lv-nav-divider, ${theme.palette.divider})`,
          }}
        >
          <Typography
            variant="caption"
            sx={{
              display: showHeader ? "block" : "none",
              flexShrink: 0,
              color: (theme) =>
                `var(--lv-nav-fg-dim, ${theme.palette.text.secondary})`,
            }}
          >
            {t("sidebar.language")}
          </Typography>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={currentLang ?? null}
            onChange={(_, value: string | null) => {
              if (value && onSwitchLang) {
                onSwitchLang(value);
              }
            }}
            sx={{
              flexWrap: "wrap",
              width: showHeader ? "auto" : "100%",
              maxWidth: showHeader ? "none" : 220,
              "& .MuiToggleButton-root": {
                flex: showHeader ? "0 0 auto" : 1,
                minHeight: showHeader ? 32 : 40,
              },
            }}
          >
            {langs.map((l) => (
              <ToggleButton
                key={l.lang}
                value={l.lang}
                sx={{ px: 1, py: 0.25, textTransform: "none" }}
              >
                {l.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>
      )}

      {audioCacheAvailable() && audioRows.size > 0 && <Box data-testid="book-audio-cache" sx={{ px: 2.5, py: 0.75, display: "flex", alignItems: "center", gap: 1, borderBottom: 1, borderColor: "divider" }}>
        <Typography variant="caption" sx={{ flex: 1, color: "text.secondary", fontVariantNumeric: "tabular-nums" }}>
          {t("audioCache.book", { done: cachedChapters, total: audioRows.size })}
        </Typography>
        {cacheFailed && <Button size="small" onClick={() => { audioPreloader.retry(); void audioPreloader.tick(); }}>{t("audioCache.retry")}</Button>}
      </Box>}
      <Box
        ref={listContainerRef}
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
          {tree.map((node) => (
            <TreeItem
              key={node.path}
              node={node}
              level={0}
              bookMode={bookMode}
              currentPath={currentPath}
              playingPath={playingPath}
              currentLang={currentLang}
              expandedPaths={expandedPaths}
              unavailable={unavailable}
              onSelect={select}
              onToggle={handleToggle}
              audioRows={audioRows}
              audioPath={audioPath}
              cacheStates={cacheStates}
            />
          ))}
        </List>
      </Box>

      {
        /* Book deploy-times footer — created on first appearance, updated on the
          last sync that changed the book. Hidden when unstamped. */
      }
      {(() => {
        const created = fmtDate(createdAt, lang);
        const updated = updatedAt !== createdAt
          ? fmtDate(updatedAt, lang)
          : null;
        const stamps = [
          created && t("landing.added", { date: created }),
          updated && t("landing.updated", { date: updated }),
        ].filter((s): s is string => Boolean(s));
        return stamps.length > 0
          ? (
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
                {stamps.join(" · ")}
              </Typography>
            </Box>
          )
          : null;
      })()}
    </Box>
    </ContentsVisible.Provider>
  );
}
