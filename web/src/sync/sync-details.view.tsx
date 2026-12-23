import { CloudDownload, GraphicEq } from "@mui/icons-material";
import { Box, LinearProgress, Typography } from "@mui/material";
import type { ReactNode } from "react";

export interface SyncDetailsBook {
  readonly slug: string;
  readonly count: string;
  readonly pct: number;
  /** Undefined when no chapter failed. */
  readonly failed: string | undefined;
}

export interface SyncDetailsViewProps {
  readonly books: readonly SyncDetailsBook[];
  /** Undefined while no prefetch runs; it has no per-file total. */
  readonly prefetching: string | undefined;
  /** Undefined while there is work to show. */
  readonly upToDate: string | undefined;
  readonly note: string;
}

/** One row per resource that is syncing, each with its own progress. Purely a
 *  status view: offline is automatic, so there are no per-book switches. */
export function SyncDetailsView(
  { books, prefetching, upToDate, note }: SyncDetailsViewProps,
): ReactNode {
  return (
    <Box sx={{ px: 2, pb: 2, display: "flex", flexDirection: "column", gap: 1.5 }}>
      {books.map((book) => <BookRow key={book.slug} {...book} />)}
      {prefetching !== undefined && (
        <Box sx={{ py: 0.5 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.5 }}>
            <CloudDownload sx={{ fontSize: 16, color: "text.secondary" }} />
            <Typography variant="body2" noWrap sx={{ flex: 1, fontWeight: 600 }}>
              {prefetching}
            </Typography>
          </Box>
          <LinearProgress sx={{ height: 4, borderRadius: 2 }} />
        </Box>
      )}
      {upToDate !== undefined && (
        <Typography variant="body2" color="text.secondary">{upToDate}</Typography>
      )}
      <Typography variant="caption" color="text.disabled" sx={{ mt: 0.5 }}>{note}</Typography>
    </Box>
  );
}

/** Aligned with the rows below it. */
export function SyncDetailsTitleView({ title }: { readonly title: string }): ReactNode {
  return (
    <Typography variant="subtitle1" sx={{ fontWeight: 700, px: 2, pb: 0.5 }}>{title}</Typography>
  );
}

function BookRow({ slug, count, pct, failed }: SyncDetailsBook): ReactNode {
  return (
    <Box sx={{ py: 0.75 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.5 }}>
        <GraphicEq sx={{ fontSize: 16, color: "text.secondary" }} />
        <Typography variant="body2" noWrap sx={{ flex: 1, fontWeight: 600 }}>{slug}</Typography>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontVariantNumeric: "tabular-nums" }}
        >
          {count}
        </Typography>
        {failed !== undefined && (
          <Typography variant="caption" color="error.main">{failed}</Typography>
        )}
      </Box>
      <LinearProgress variant="determinate" value={pct} sx={{ height: 4, borderRadius: 2 }} />
    </Box>
  );
}
