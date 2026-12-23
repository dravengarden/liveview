// BottomDockView — the dock's box: one opaque material behind a status strip, an
// accessory and the surface's bar, stacked in normal flow. The container
// (bottom-dock.tsx) measures it and portals rows into the slots.

import { Box, type SxProps, type Theme } from "@mui/material";
import type { ReactNode, Ref } from "react";

export interface BottomDockViewProps {
  readonly dockRef: Ref<HTMLDivElement>;
  readonly stripRef: Ref<HTMLElement>;
  readonly accessoryRef: Ref<HTMLElement>;
  /** The surface's bar, rendered as the dock's last row. */
  readonly bar?: ReactNode;
  /** Bottom offset (a CSS length). */
  readonly lift: string;
  readonly sx?: SxProps<Theme> | undefined;
}

export function BottomDockView(
  { dockRef, stripRef, accessoryRef, bar, lift, sx }: BottomDockViewProps,
): ReactNode {
  return (
    <Box
      ref={dockRef}
      data-lv-dock
      sx={[
        {
          position: "absolute",
          left: 0,
          right: 0,
          bottom: lift,
          zIndex: (t) => t.zIndex.appBar,
          display: "flex",
          flexDirection: "column",
          // The shared opaque material. No backdrop-filter: the reader and
          // shelf scroll underneath, and WebKit would re-rasterize them
          // every frame for a blur invisible at this opacity.
          bgcolor: "background.default",
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box ref={stripRef} data-lv-dock-slot="strip" sx={{ display: "contents" }} />
      <Box ref={accessoryRef} data-lv-dock-slot="accessory" sx={{ display: "contents" }} />
      {bar}
    </Box>
  );
}
