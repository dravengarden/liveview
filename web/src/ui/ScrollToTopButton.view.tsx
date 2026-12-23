import { Fab, Fade } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { KeyboardArrowUp as UpIcon } from "@mui/icons-material";

export interface ScrollToTopButtonViewProps {
  readonly shown: boolean;
  readonly label: string;
  /** CSS length added to the bottom offset (see the container). */
  readonly bottomLift: string;
  readonly onPress: () => void;
}

/** A floating "scroll to top" disc. Positioned `absolute`, so it must live
 *  inside a `position: relative` content area. */
export function ScrollToTopButtonView(
  { shown, label, bottomLift, onPress }: ScrollToTopButtonViewProps,
): React.JSX.Element {
  return (
    <Fade in={shown}>
      <Fab
        size="small"
        aria-label={label}
        onClick={onPress}
        sx={{
          position: "absolute",
          right: "calc(16px + env(safe-area-inset-right, 0px))",
          bottom:
            `calc(16px + env(safe-area-inset-bottom, 0px) + ${bottomLift})`,
          zIndex: 3,
          // NO backdrop-filter. This disc floats over the reader's scroller, and a
          // `backdrop-filter: blur()` re-rasterizes the moving content under it
          // EVERY frame — on iPad landscape it sits in the empty side margin, so
          // dragging there janked the whole scroll (root cause of "在这个区域上下
          // 滑动会卡"). Same call already made for the bottom bars. Use a NEAR-OPAQUE
          // solid tint instead: legible over busy text without the per-frame blur.
          color: "text.secondary",
          bgcolor: (t) =>
            alpha(
              t.palette.background.paper,
              t.palette.mode === "dark" ? 0.88 : 0.94,
            ),
          border: 1,
          borderColor: "divider",
          boxShadow: 2,
          "&:hover": {
            bgcolor: (t) =>
              alpha(
                t.palette.background.paper,
                t.palette.mode === "dark" ? 0.95 : 0.99,
              ),
          },
        }}
      >
        <UpIcon />
      </Fab>
    </Fade>
  );
}
