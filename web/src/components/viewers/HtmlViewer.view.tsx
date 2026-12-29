import type { ReactNode } from "react";
import { Box } from "@mui/material";

export function HtmlView({ url, path, isolated = false }: {
  readonly url: string;
  readonly path: string;
  /** Give the document an origin of its own, away from the reader's data. */
  readonly isolated?: boolean;
}): ReactNode {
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
        {...(isolated ? { sandbox: "allow-scripts allow-popups allow-forms" } : {})}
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
