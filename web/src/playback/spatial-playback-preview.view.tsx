import { rem } from "@/px";
import { LIVEVIEW_BRAND, LIVEVIEW_RADII } from "@/brand";
import { Box, CircularProgress, IconButton } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { Pause, PlayArrow } from "@mui/icons-material";

export interface SpatialPlaybackPreviewViewProps {
  /** `ready`: nothing is loaded and a tap starts the current page. */
  readonly state: "loading" | "playing" | "paused" | "ready";
  /** Playing, or waiting to: the next tap pauses. */
  readonly active: boolean;
  readonly label: string;
  readonly onClick: () => void;
}

/** The bounded playback control on the narrow rail beside the Contents drawer. */
export function SpatialPlaybackPreviewView(
  { state, active, label, onClick }: SpatialPlaybackPreviewViewProps,
): React.JSX.Element {
  return (
    <Box
      data-lv-spatial-playback-preview
      data-state={state}
      sx={{
        width: 52,
        minHeight: 76,
        py: 0.75,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 0.5,
        border: 1,
        borderColor: (theme) =>
          alpha(
            theme.palette.common.white,
            theme.palette.mode === "dark" ? 0.14 : 0.72,
          ),
        borderRadius: `${LIVEVIEW_RADII.control + 6}px`,
        bgcolor: (theme) =>
          alpha(
            theme.palette.background.paper,
            theme.palette.mode === "dark" ? 0.96 : 0.97,
          ),
        boxShadow: (theme) =>
          [
            `0 12px 30px ${
              alpha(
                theme.palette.common.black,
                theme.palette.mode === "dark" ? 0.34 : 0.16,
              )
            }`,
            `inset 0 1px 0 ${
              alpha(
                theme.palette.common.white,
                theme.palette.mode === "dark" ? 0.12 : 0.78,
              )
            }`,
          ].join(", "),
      }}
    >
      <IconButton
        aria-label={label}
        onClick={onClick}
        sx={{
          width: 44,
          height: 44,
          color: active ? LIVEVIEW_BRAND.activity : "primary.main",
          "&:active": { transform: "scale(0.92)" },
        }}
      >
        {state === "loading"
          ? <CircularProgress size={rem(24)} color="inherit" />
          : active
          ? <Pause sx={{ fontSize: rem(27) }} />
          : <PlayArrow sx={{ fontSize: rem(29) }} />}
      </IconButton>
      <Box
        aria-hidden
        sx={{
          width: active ? 16 : 5,
          height: 4,
          borderRadius: 999,
          bgcolor: active ? LIVEVIEW_BRAND.activity : "divider",
          transition: "width 160ms ease, background-color 160ms ease",
        }}
      />
    </Box>
  );
}
