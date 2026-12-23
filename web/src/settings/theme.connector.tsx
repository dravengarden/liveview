import { useAtomValue } from "@effect/atom-react";
import { type ReactNode, useMemo } from "react";
import { createReaderTheme } from "./reader-theme.ts";
import { theme } from "./settings.model.ts";
import { ThemeView } from "./theme.view.tsx";

/** The app in the chosen theme. `pageStyleSession` styles the document around it. */
export function ThemeConnector({ children }: { readonly children: ReactNode }): ReactNode {
  const chosen = useAtomValue(theme);
  const muiTheme = useMemo(() => createReaderTheme(chosen), [chosen]);
  return <ThemeView theme={muiTheme}>{children}</ThemeView>;
}
