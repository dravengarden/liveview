import type { ReactNode, Ref } from "react";
import { Alert, Box, Skeleton } from "@mui/material";
import { SentenceList, type SentenceListProps, sentenceSx } from "./sentence-list.view.tsx";

export interface AudiobookPlayerViewProps extends SentenceListProps {
  readonly scrollRef: Ref<HTMLDivElement>;
  /** Reading margin on both sides, in px. */
  readonly margin: number;
  readonly columnMax: number | string;
  readonly lineHeight: number;
  readonly error: string | undefined;
  /** Replaces the text when the chapter has no usable transcript. */
  readonly transcriptNotice: string | undefined;
  readonly loadingLabel: string;
  /** Under the text: the prev/next chapter pager. */
  readonly footer: ReactNode;
  readonly scrollToTop: ReactNode;
  readonly transport: ReactNode;
  /** A wheel or touch-drag, never a programmatic scroll. */
  readonly onUserScroll: () => void;
}

/** The read-along page: the spoken text of the playing chapter, the current
 *  sentence highlighted, over the docked transport. */
export function AudiobookPlayerView(
  { sentences, currentIdx, onSelect, onUserScroll, ...props }: AudiobookPlayerViewProps,
): React.JSX.Element {
  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        // Positioning context for the scroll-to-top button.
        position: "relative",
      }}
    >
      {props.error !== undefined && (
        <Alert severity="error" square sx={{ py: 0.25 }}>{props.error}</Alert>
      )}

      <Box
        ref={props.scrollRef}
        // Tag the audio read-along scroller so the navbar title-tap
        // (scrollReaderBottom in App.tsx) and the scroll-to-top FAB find and
        // scroll it — the same `[data-lv-scroller="reader"]` hook the text reader
        // (MarkdownViewer) uses. Without this the gesture was a no-op here.
        data-lv-scroller="reader"
        onWheel={onUserScroll}
        onTouchMove={onUserScroll}
        // Horizontal padding IS the reading MARGIN setting (same as the text
        // reader's MarkdownViewer), so the read-along gutter tracks Settings →
        // Reading → Margin instead of a hardcoded value.
        sx={{
          flex: 1,
          overflowY: "auto",
          px: `${props.margin}px`,
          pt: 4,
          // The read-along scrolls under the bottom dock (strip, transport,
          // bar): clear it at the end, and keep follow-mode centring from
          // parking the spoken line under it.
          pb: "calc(32px + var(--lv-dock-h, 0px))",
          scrollPaddingBottom: "var(--lv-dock-h, 0px)",
        }}
      >
        <Box
          sx={[
            {
              maxWidth: props.columnMax,
              mx: "auto",
              fontFamily: "var(--lv-reading-font)",
              lineHeight: props.lineHeight,
              // rem so it tracks the app-wide font-size (root font-size) setting.
              fontSize: "1.05rem",
            },
            sentenceSx,
          ]}
        >
          {props.transcriptNotice !== undefined
            ? <Alert severity="info">{props.transcriptNotice}</Alert>
            : sentences.length === 0
            ? (
              // No sentences yet — the chapter's text is still loading (or being
              // synthesized). Show a shimmer skeleton of text lines, NOT a blank
              // column or a lone spinner, so the read-along never reads as empty.
              <Box
                aria-label={props.loadingLabel}
                sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}
              >
                {[96, 88, 92, 70, 94, 84, 90, 62, 86].map((w, i) => (
                  <Skeleton key={i} variant="text" width={`${w}%`} sx={{ fontSize: "1.2rem" }} />
                ))}
              </Box>
            )
            : <SentenceList sentences={sentences} currentIdx={currentIdx} onSelect={onSelect} />}
          {/* Prev/next chapter pager — inside the centred reading column. */}
          {props.footer}
        </Box>
      </Box>

      {
        /* Reliable "back to chapter top": iOS reserves the status-bar tap (and it
          never reaches an inner scroll container anyway), so the read-along needs
          the same explicit FAB the text reader has, lifted above the dock. */
      }
      {props.scrollToTop}
      {props.transport}
    </Box>
  );
}
