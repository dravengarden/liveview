import type { ReactNode, RefCallback } from "react";
import { Box, Typography } from "@mui/material";
import { ViewerNotice } from "./ViewerNotice.view.tsx";

export type ExcalidrawViewProps =
  | { readonly state: "loading" }
  | { readonly state: "invalid" }
  /** The Excalidraw library is not on the page: only a summary can be shown. */
  | { readonly state: "unavailable"; readonly elements: number }
  | { readonly state: "ready"; readonly mountDrawing: RefCallback<HTMLElement> };

export function ExcalidrawView(props: ExcalidrawViewProps): ReactNode {
  if (props.state === "loading") return <ViewerNotice text="Loading..." />;
  if (props.state === "invalid") {
    return (
      <Box
        sx={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "error.main",
        }}
      >
        <Typography>Failed to parse Excalidraw file</Typography>
      </Box>
    );
  }

  if (props.state === "unavailable") {
    return (
      <Box
        sx={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          color: "text.secondary",
          gap: 2,
        }}
      >
        <Typography>Excalidraw viewer not loaded</Typography>
        <Typography variant="body2">
          {props.elements} elements in diagram
        </Typography>
      </Box>
    );
  }

  return (
    <Box
      ref={props.mountDrawing}
      sx={{
        flex: 1,
        overflow: "hidden",
        "& .excalidraw": {
          width: "100%",
          height: "100%",
        },
      }}
    />
  );
}
