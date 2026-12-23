import type { ReactNode, RefCallback } from "react";
import { Box, Chip, Stack, Typography } from "@mui/material";
import { Code as CodeIcon } from "@mui/icons-material";
import { ViewerNotice } from "./ViewerNotice.view.tsx";

export interface TypstViewProps {
  /** Null while there is nothing to show. */
  readonly source: string | null;
  readonly path: string;
  /** Highlights the code element it is attached to. */
  readonly highlightCode: RefCallback<HTMLElement>;
}

export function TypstView({ source, path, highlightCode }: TypstViewProps): ReactNode {
  if (!source) return <ViewerNotice text="Loading..." />;
  return (
    <Box
      sx={{
        flex: 1,
        overflow: "auto",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <Stack
        direction="row"
        spacing={1}
        alignItems="center"
        sx={{
          p: 2,
          borderBottom: 1,
          borderColor: "divider",
          bgcolor: "background.paper",
        }}
      >
        <CodeIcon fontSize="medium" color="action" />
        <Typography variant="body2" color="text.secondary">
          {path}
        </Typography>
        <Chip
          label="Typst"
          size="small"
          variant="outlined"
          sx={{ ml: "auto" }}
        />
      </Stack>
      <Box
        sx={{
          flex: 1,
          overflow: "auto",
          p: 0,
          "& pre": {
            m: 0,
            p: 2,
            height: "100%",
            overflow: "auto",
            borderRadius: 0,
          },
          "& code": {
            fontFamily: "'JetBrains Mono', 'Fira Code', Consolas, monospace",
            fontSize: 14,
            lineHeight: 1.6,
          },
        }}
      >
        <pre>
          <code ref={highlightCode} className="language-typst">
            {source}
          </code>
        </pre>
      </Box>
    </Box>
  );
}
