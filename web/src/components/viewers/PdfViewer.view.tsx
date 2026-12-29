import type { ReactNode } from "react";
import { Box } from "@mui/material";

export function PdfView({ url, path }: { readonly url: string; readonly path: string; readonly isolated?: boolean }): ReactNode {
  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        overflow: "hidden",
      }}
    >
      <Box
        component="iframe"
        src={url}
        title={path}
        sx={{
          width: "100%",
          height: "100%",
          border: "none",
        }}
      />
    </Box>
  );
}
