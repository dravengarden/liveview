import { useContext } from "react";
import { type ShellLabels, ShellLabelsContext } from "./shell-labels.ts";

/** The strings the nearest ShellLabelsProvider supplies; English without one. */
export function useShellLabels(): ShellLabels {
  return useContext(ShellLabelsContext);
}
