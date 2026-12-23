// The two looks of the connection / version banner: a full-width bar on the top
// edge and a tappable pill above the bottom chrome. Policy lives in
// app/connection-store.ts, wiring in app/connection.connector.tsx.

import { Box, Button, CircularProgress } from "@mui/material";
import CheckIcon from "@mui/icons-material/Check";
import CloudOffIcon from "@mui/icons-material/CloudOffOutlined";
import type { ReactNode } from "react";

export type StatusBannerKind = "down" | "reconnected" | "update";

// MUI palette per banner kind: an outage is a calm WARNING (yellow), not an
// alarm — the app stays fully usable offline and retries are unbounded, so red
// would overstate it. Green recovery flash; blue (info) update.
function bannerPalette(kind: StatusBannerKind): "warning" | "success" | "info" {
  if (kind === "down") {
    return "warning";
  }
  if (kind === "reconnected") {
    return "success";
  }
  return "info";
}

export interface StatusBannerViewProps {
  readonly kind: StatusBannerKind;
  /** The status line; replaced by `action` when there is one. */
  readonly label: string;
  /** The app works offline, so an outage shows a calm glyph, not a spinner. */
  readonly offlineCapable: boolean;
  /** An explicit step the reader can take from the bar. */
  readonly action?: {
    readonly label: string;
    readonly busy: boolean;
    readonly onPress: () => void;
  } | undefined;
  readonly error?: string | undefined;
}

// Full-width overlay bar tracking the app's socket + build version. All three
// states are the SAME bar — `position: fixed` keeps it on top of everything and
// out of the layout flow, so it never pushes content down or disturbs whatever
// the user is doing (`pointer-events: none` also lets taps fall through to the
// chrome it floats over):
//   - red "down"          — a sustained reconnect failure (spinner);
//   - green "reconnected"  — recovery, auto-dismissed (check);
//   - blue "update"        — a redeploy was detected; counts 3→0 and then clears
//                            caches + hard-reloads into the new build on its own.
export function StatusBannerView(
  { kind, label, offlineCapable, action, error }: StatusBannerViewProps,
): ReactNode {
  const palette = bannerPalette(kind);
  return (
    <Box
      role="status"
      aria-live="polite"
      sx={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 1,
        px: 2,
        py: 0.75,
        // Owns the notch when shown (it's the topmost element).
        pt: "calc(env(safe-area-inset-top, 0px) + 6px)",
        bgcolor: `${palette}.main`,
        color: `${palette}.contrastText`,
        fontSize: "0.8125rem",
        fontWeight: 500,
        // Purely informational — never eat taps meant for the UI underneath.
        pointerEvents: "none",
        zIndex: (t) => t.zIndex.tooltip + 1,
      }}
    >
      {kind === "down" && (offlineCapable
        ? <CloudOffIcon sx={{ fontSize: "1.125rem" }} />
        : <CircularProgress size={14} color="inherit" thickness={5} />)}
      {kind === "reconnected" && <CheckIcon sx={{ fontSize: "1.125rem" }} />}
      {action === undefined && <span>{label}</span>}
      {action && (
        <Button color="inherit" size="small" disabled={action.busy} sx={{ pointerEvents: "auto" }} onClick={action.onPress}>
          {action.label}
        </Button>
      )}
      {error !== undefined && <span role="alert">{error}</span>}
    </Box>
  );
}

export interface UpdatePillViewProps {
  readonly label: string;
  readonly busy: boolean;
  /** CSS length of the bottom chrome the pill sits above. */
  readonly bottomOffset: string;
  readonly onPress: () => void;
}

/** A deferred update as a bottom pill, reachable and clear of the content top. */
export function UpdatePillView(
  { label, busy, bottomOffset, onPress }: UpdatePillViewProps,
): ReactNode {
  return (
    <Box
      role="status"
      aria-live="polite"
      sx={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: `max(calc(${bottomOffset} + 12px), calc(env(safe-area-inset-bottom, 0px) + 12px))`,
        display: "flex",
        justifyContent: "center",
        px: 2,
        // Only the pill takes taps; the strip around it stays transparent.
        pointerEvents: "none",
        zIndex: (t) => t.zIndex.tooltip + 1,
        // The open spatial drawer owns the bottom edge with its own controls.
        "html[data-lv-spatial-drawer-open] &": { display: "none" },
      }}
    >
      <Button
        variant="contained"
        disableElevation
        disabled={busy}
        onClick={onPress}
        startIcon={busy
          ? <CircularProgress size={14} color="inherit" thickness={5} />
          : undefined}
        sx={{
          pointerEvents: "auto",
          minHeight: 40,
          px: 2,
          borderRadius: 999,
          textTransform: "none",
          fontWeight: 600,
          maxWidth: "100%",
        }}
      >
        {label}
      </Button>
    </Box>
  );
}
