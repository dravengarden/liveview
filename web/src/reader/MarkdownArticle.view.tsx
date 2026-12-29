import { memo, type ReactNode, type RefCallback, useMemo } from "react";
import { Box } from "@mui/material";

export interface MarkdownArticleProps {
  readonly labels?: { readonly contents: string; readonly search: string; readonly missing: string };
  readonly published?: import("./article.domain.ts").Published | undefined;
  /** Server-rendered markdown. Empty shows an empty page. */
  readonly documentKey?: string;
  readonly html: string;
  /** Fixed comfortable column cap in px (centred). */
  readonly columnWidth: number;
  /** Side margin of the reading column in px. */
  readonly contentMaxWidth: number;
  /** Line height applied to .markdown-body via the --lv-line-height CSS var. */
  readonly lineHeight: number;
  /** Attaches to the scroller around the article; everything imperative (code
   *  colours, diagrams, math, figures, scroll position, read-along) hangs off it. */
  readonly mountDocument: RefCallback<HTMLElement>;
  readonly mountArticle: RefCallback<HTMLElement>;
  /** Attaches to the reading-progress bar. */
  readonly mountProgress: RefCallback<HTMLElement>;
  /** Rendered into placeholders inside the article (portals). */
  readonly embeds?: ReactNode;
  /** Under the text, inside the reading column — the prev/next chapter pager.
   *  Scrolls with the text and clears the bottom bars via the scroller's own
   *  foot padding. */
  readonly footer?: ReactNode;
  /** Pinned over the page: back-to-top and the read-aloud transport. */
  readonly overlay?: ReactNode;
}

/** One markdown chapter. Renders the HTML once per chapter: React must never
 *  write it again, or it would wipe what `mountArticle` drew into it. */
export const MarkdownArticle = memo(function MarkdownArticle({
  html,
  documentKey,
  published,
  labels,
  columnWidth,
  contentMaxWidth,
  lineHeight,
  mountArticle,
  mountDocument,
  mountProgress,
  embeds,
  footer,
  overlay,
}: MarkdownArticleProps): ReactNode {
  // A new object would make React write the HTML again.
  const inner = useMemo(() => ({ __html: html }), [html]);
  // Reading-layout vars from settings → applied as CSS custom properties on
  // the inner column. `.markdown-body` reads --lv-line-height; max-width is
  // applied directly so layout responds without an extra CSS round-trip.
  const innerSx = {
    // Fixed comfortable column cap (centred); the user-controlled value is the
    // side MARGIN, applied as the scroll container's horizontal padding below.
    maxWidth: `${columnWidth}px`,
    mx: "auto",
    // CSS custom prop consumed by markdown.css. (Font size scales globally via
    // the root font-size, so there's no per-reader scale var here.)
    "--lv-line-height": String(lineHeight),
  } as const;

  if (!html) {
    return (
      <Box sx={{ flex: 1, overflow: "auto", p: 4 }}>
        <Box className="markdown-body" sx={innerSx} />
      </Box>
    );
  }

  return (
    <Box
      // `view-transition-name` scopes the chapter cross-fade to the reader area,
      // so the sidebar/chrome don't animate. Only one element may carry a given
      // name, and one article is mounted at a time.
      style={{ viewTransitionName: "lv-content" }}
      sx={{
        position: "relative",
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
      }}
    >
      {
        /* Reading progress updates only after the gesture settles. No
        scroll-linked animation or per-frame JavaScript touches the reader. */
      }
      <Box
        ref={mountProgress}
        aria-hidden
        sx={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          height: "3px",
          zIndex: 4,
          transformOrigin: "left center",
          transform: "scaleX(0)",
          transition: "transform 120ms ease-out",
          bgcolor: "primary.main",
          opacity: 0.85,
          pointerEvents: "none",
        }}
      />
      <Box
        ref={mountArticle}
        data-lv-scroller="reader"
        sx={{
          flex: 1,
          // Without min-height:0 a flex child won't shrink below its content, so
          // overflow:auto never engages and the page can't scroll (notably on
          // iOS, where there's no trackpad to mask it).
          minHeight: 0,
          overflow: "auto",
          // Vertical padding fixed; horizontal padding IS the reading margin.
          pt: { xs: 2, md: 4 },
          // The text scrolls under the bottom dock (strip, read-aloud
          // transport, bar): the foot padding clears it, and scroll padding
          // keeps the read-aloud follow from parking the spoken sentence
          // under it. Restore-by-ratio reads scrollHeight after this padding.
          pb: {
            xs: "calc(16px + var(--lv-dock-h, 0px))",
            md: "calc(32px + var(--lv-dock-h, 0px))",
          },
          scrollPaddingBottom: "var(--lv-dock-h, 0px)",
          px: `${contentMaxWidth}px`,
          "& img": {
            cursor: "zoom-in",
          },
          "& .copy-btn": {
            position: "absolute",
            top: 8,
            right: 8,
            px: 1.5,
            py: 0.5,
            fontSize: 12,
            bgcolor: "action.hover",
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
            cursor: "pointer",
            opacity: 0,
            transition: "opacity 0.2s",
            "&:hover": {
              bgcolor: "action.selected",
            },
            // Touch screens have no hover to reveal it: keep it visible and
            // give it a tappable height instead of an invisible hit area.
            "@media (hover: none)": {
              opacity: 1,
              minHeight: 32,
              px: 1.25,
              top: 4,
              right: 4,
            },
          },
          "& pre:hover .copy-btn": {
            opacity: 1,
          },
          // The always-visible touch button is taller than a one-line block's
          // slim padding; without room it was clipped in half by the block's
          // own overflow.
          "@media (hover: none)": {
            "& pre:has(> .copy-btn)": {
              minHeight: 40,
            },
          },
        }}
      >
        {
          /* One node (fence placeholders included) — keeps the structure the
            read-along highlight + sourcepos anchors depend on. */
        }
        {published && labels && (
          <Box
            key={`tools-${published.hash}`}
            component="details"
            data-chapter-tools=""
            sx={{
              maxWidth: columnWidth, mx: "auto", mb: 1.5, fontSize: "0.875rem", color: "text.secondary",
              "& summary": { cursor: "pointer", width: "fit-content" },
              "& a": { display: "block", py: 0.75, color: "text.primary" },
              "& input": { p: 1, my: 1, width: "100%", font: "inherit", color: "inherit",
                bgcolor: "background.paper", border: 1, borderRadius: 1, borderColor: "divider" },
            }}
          >
            <summary>{labels.contents}</summary>
            <form role="search">
              <input type="search" aria-label={labels.search} placeholder={labels.search} required />
              <output hidden>{labels.missing}</output>
            </form>
            <nav aria-label={labels.contents}>
              {published.outline.map(({ block, text }) => <a key={block} href={`#${block}`}>{text}</a>)}
            </nav>
          </Box>
        )}
        <Box
          key={documentKey ?? published?.hash}
          ref={mountDocument}
          className={published ? "doc" : "markdown-body"}
          lang={published?.lang}
          sx={published ? { ...innerSx, "--doc-leading": String(lineHeight), "--doc-font": "var(--lv-reading-font, system-ui)",
            overflowAnchor: "none", userSelect: "text", WebkitTouchCallout: "default", "--doc-page": "var(--lv-page-bg)", color: "text.primary",
            "& > .lv-page": { display: "flow-root" },
            "@media screen": {
              "& > .lv-page[data-paint]": { contentVisibility: "auto", height: "48em", overflow: "clip" },
            },
            "& h1": { fontSize: "var(--doc-h1)" },
            "& h2": { fontSize: "var(--doc-h2)" },
            "& h3": { fontSize: "var(--doc-h3)" },
          } : innerSx}
          dangerouslySetInnerHTML={published?.staged ? undefined : inner}
        />
        {embeds}
        {footer && (
          <Box sx={{ maxWidth: `${columnWidth}px`, mx: "auto" }}>
            {footer}
          </Box>
        )}
      </Box>
      {overlay}
    </Box>
  );
});
