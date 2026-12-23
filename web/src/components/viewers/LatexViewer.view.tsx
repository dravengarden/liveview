import { type ReactNode, useMemo } from "react";
import { Box, CircularProgress, Typography } from "@mui/material";
import { ViewerNotice } from "./ViewerNotice.view.tsx";

export type LatexViewProps =
  | { readonly state: "loading" }
  | { readonly state: "typesetting" }
  /** KaTeX could not be loaded: the source is shown as written. */
  | { readonly state: "raw"; readonly source: string }
  | { readonly state: "ready"; readonly html: string; readonly dark: boolean };

export function LatexView(props: LatexViewProps): ReactNode {
  if (props.state === "loading") return <ViewerNotice text="Loading..." />;
  if (props.state === "typesetting") {
    return (
      <Box sx={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "text.secondary" }}>
        <CircularProgress size={28} />
      </Box>
    );
  }

  if (props.state === "raw") {
    return (
      <Box
        sx={{
          flex: 1,
          overflow: "auto",
          p: 4,
          fontFamily: "monospace",
          fontSize: 14,
          whiteSpace: "pre-wrap",
          bgcolor: "background.paper",
        }}
      >
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          KaTeX not loaded. Showing raw LaTeX:
        </Typography>
        <pre style={{ margin: 0 }}>{props.source}</pre>
      </Box>
    );
  }

  return <LatexPage html={props.html} dark={props.dark} />;
}

function LatexPage({ html, dark }: { html: string; dark: boolean }): ReactNode {
  // A new object would make React write the HTML again.
  const inner = useMemo(() => ({ __html: html }), [html]);
  return (
    <Box
      sx={{
        flex: 1,
        overflow: "auto",
        p: 4,
        bgcolor: dark ? "background.paper" : "#ffffff",
        color: dark ? "text.primary" : "#000000",
        "& .katex": {
          fontSize: "1.2em",
        },
        "& .katex-display": {
          margin: "1em 0",
          textAlign: "center",
        },
        "& .katex-error": {
          color: "error.main",
          fontFamily: "monospace",
        },
        "& h2": {
          fontSize: "1.5em",
          fontWeight: "bold",
          mt: 3,
          mb: 2,
        },
        "& h3": {
          fontSize: "1.25em",
          fontWeight: "bold",
          mt: 2,
          mb: 1,
        },
      }}
      dangerouslySetInnerHTML={inner}
    />
  );
}
