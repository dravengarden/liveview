import { type ReactNode, useMemo } from "react";
import { DEFAULT_SHELL_LABELS, type ShellLabels, ShellLabelsContext } from "./shell-labels.ts";

/** Supplies the strings of every shell primitive below it. */
export function ShellLabelsProvider(
  { labels, children }: { readonly labels: Partial<ShellLabels>; readonly children: ReactNode },
): ReactNode {
  const value = useMemo(() => ({ ...DEFAULT_SHELL_LABELS, ...labels }), [labels]);
  return <ShellLabelsContext.Provider value={value}>{children}</ShellLabelsContext.Provider>;
}
