import type { ReactNode } from "react";
import { Box } from "@mui/material";

// Read-only JSON view: formatted text in a <pre>. This used to embed Monaco
// (~5 MB, CDN-loaded) for a rarely-opened file type — dropped entirely in favour
// of a formatted block.
export function JsonView({ text }: { readonly text: string }): ReactNode {
  return (
    <Box
      sx={{
        flex: 1,
        overflow: "auto",
        p: 2,
        fontFamily: "monospace",
        fontSize: 14,
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        bgcolor: "background.paper",
      }}
    >
      <pre style={{ margin: 0 }}>{text}</pre>
    </Box>
  );
}
