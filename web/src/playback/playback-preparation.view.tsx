import type { ReactNode } from "react";
import { Box, Button, LinearProgress, Typography } from "@mui/material";

export interface PlaybackPreparationViewProps {
  /** What is being prepared, or null to show the timeline in `children`. */
  readonly status: {
    readonly phase: string;
    readonly title: string;
    /** The short name of the voice being prepared. */
    readonly voice: string | undefined;
    readonly hint: string | null;
    /** Offers the retry; absent while preparation still runs. */
    readonly retryLabel: string | undefined;
  } | null;
  /** The waited time, on its own clock. */
  readonly elapsed: ReactNode;
  /** The panel is on screen; a hidden one must not announce its stages. */
  readonly live: boolean;
  readonly onRetry: () => void;
  readonly children: ReactNode;
}

/** Replaces a meaningless 0:00 / disabled scrubber with the actual preparation
 * stage. The server reports stages, not a completion fraction: no fake percent
 * or countdown. Once audio is playable, the ordinary timeline returns. */
export function PlaybackPreparationView(
  { status, elapsed, live, onRetry, children }: PlaybackPreparationViewProps,
): React.JSX.Element {
  if (!status) {
    return <Box sx={{ display: "flex", alignItems: "center", gap: 1, flex: 1, minWidth: 0 }}>{children}</Box>;
  }
  const { phase, title, voice, hint, retryLabel } = status;
  const failed = retryLabel !== undefined;
  return (
    <Box data-testid="playback-preparation" data-phase={phase} sx={{ flex: 1, minWidth: 0, py: 0.75 }}>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
        <Typography variant="body2" color={failed ? "error" : "text.primary"} fontWeight={600} role="status" aria-live={live ? "polite" : "off"} noWrap>
          {title}{voice && !failed ? ` · ${voice}` : ""}
        </Typography>
        {!failed && elapsed}
        {failed && <Button size="small" onClick={onRetry} sx={{ minHeight: 40, py: 0 }}>{retryLabel}</Button>}
      </Box>
      {!failed && <LinearProgress aria-label={title} sx={{ my: 0.75, height: 3, borderRadius: 1,
        "@media (prefers-reduced-motion: reduce)": { "& .MuiLinearProgress-bar": { animation: "none", transform: "none", width: "35%" } },
      }} />}
      <Typography variant="caption" color="text.secondary" sx={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {hint}
      </Typography>
    </Box>
  );
}

export function ElapsedLabel({ text }: { readonly text: string }): React.JSX.Element {
  return (
    <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
      {text}
    </Typography>
  );
}
