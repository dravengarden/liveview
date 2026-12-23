import type { ReactNode } from "react";
import { Box } from "@mui/material";

export function HtmlView({ url, path }: { readonly url: string; readonly path: string }): ReactNode {
  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        overflow: "hidden",
      }}
    >
      <iframe
        src={url}
        title={path}
        style={{
          width: "100%",
          height: "100%",
          border: "none",
          backgroundColor: "white",
        }}
      />
    </Box>
  );
}
