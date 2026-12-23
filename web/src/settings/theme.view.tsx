import { CssBaseline, ThemeProvider } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import type { ReactNode } from "react";

export interface ThemeViewProps {
  readonly theme: Theme;
  readonly children: ReactNode;
}

/** `children` in a reader theme, on its page colour. */
export function ThemeView({ theme, children }: ThemeViewProps): ReactNode {
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      {children}
    </ThemeProvider>
  );
}
