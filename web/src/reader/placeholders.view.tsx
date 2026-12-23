import { rem } from "@/px";
import type { ReactNode } from "react";
import { Box, Button, CircularProgress, Skeleton, Typography } from "@mui/material";
import { Description as FileIcon } from "@mui/icons-material";

/** Why there is no document on screen. */
export function DocumentNotice({ text }: { readonly text: string }): ReactNode {
  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        color: "text.secondary",
      }}
    >
      <FileIcon sx={{ fontSize: rem(64), mb: 2, opacity: 0.5 }} />
      <Typography variant="body1">{text}</Typography>
    </Box>
  );
}

/** Spinner shown while a code-split viewer chunk downloads. */
export function ViewerLoading(): ReactNode {
  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "text.secondary",
      }}
    >
      <CircularProgress size={28} />
    </Box>
  );
}

/** A chapter that could not be loaded, instead of a blank or stale reader.
 *  Offline and not downloaded is calm guidance; a genuine failure offers the
 *  same retry. */
export function ChapterFailure({ text, retryLabel, onRetry }: {
  readonly text: string;
  readonly retryLabel: string;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 1.5,
        px: 4,
        textAlign: "center",
        color: "text.secondary",
      }}
    >
      <Typography variant="body1">{text}</Typography>
      <Button variant="outlined" size="small" onClick={onRetry}>
        {retryLabel}
      </Button>
    </Box>
  );
}

/** Reading-shaped loading placeholder: a title bar + paragraph lines laid out in
 *  the same centred column the reader uses, so opening a book shows the page
 *  *taking shape* instead of a blank white flash while `/api/file` is in flight.
 *  Shown only on a COLD open (no prior content); chapter→chapter nav keeps the
 *  previous text up and cross-fades, so the skeleton never flashes mid-book. */
export function ReaderSkeleton(
  { contentMaxWidth, columnWidth }: {
    readonly contentMaxWidth: number;
    readonly columnWidth: number;
  },
): ReactNode {
  // A few paragraphs of varying length — the last line of each is short, like
  // real prose. Pure visual filler; widths chosen to read as text, not a table.
  const paras = [
    [92, 88, 95, 60],
    [90, 96, 84, 91, 48],
    [94, 87, 92, 70],
    [89, 93, 86, 95, 55],
  ];
  return (
    <Box
      aria-busy
      aria-label="Loading"
      sx={{ flex: 1, overflow: "hidden", px: `${contentMaxWidth}px`, py: 4 }}
    >
      <Box sx={{ maxWidth: `${columnWidth}px`, mx: "auto" }}>
        {/* Chapter title */}
        <Skeleton
          variant="text"
          animation="wave"
          sx={{ fontSize: rem(34), width: "70%", mb: 3 }}
        />
        {paras.map((lines, p) => (
          <Box key={p} sx={{ mb: 3 }}>
            {lines.map((w, i) => (
              <Skeleton
                key={i}
                variant="text"
                animation="wave"
                sx={{ fontSize: rem(18), width: `${w}%` }}
              />
            ))}
          </Box>
        ))}
      </Box>
    </Box>
  );
}
