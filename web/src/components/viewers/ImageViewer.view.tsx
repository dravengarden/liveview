import type { ReactNode } from "react";
import { Box } from "@mui/material";

export function ImageView({ url, path }: { readonly url: string; readonly path: string; readonly isolated?: boolean }): ReactNode {
  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "auto",
        p: 2,
        bgcolor: "background.default",
      }}
    >
      <Box
        component="img"
        src={url}
        alt={path}
        sx={{
          maxWidth: "100%",
          maxHeight: "100%",
          objectFit: "contain",
          borderRadius: 1,
          boxShadow: 1,
        }}
      />
    </Box>
  );
}
