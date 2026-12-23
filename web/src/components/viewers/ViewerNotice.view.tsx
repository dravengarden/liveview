import type { ReactNode } from "react";
import { Box } from "@mui/material";

/** A viewer with nothing to show yet: its message centred in the content area. */
export function ViewerNotice({ text }: { readonly text: string }): ReactNode {
  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "text.secondary",
      }}
    >
      {text}
    </Box>
  );
}
