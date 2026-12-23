import type { ReactNode } from "react";
import { useShellLabels } from "./shell-labels.tsx";
import { TemporaryNavView, type TemporaryNavViewProps } from "./temporary-nav.view.tsx";

export function TemporaryNav(props: Omit<TemporaryNavViewProps, "labels">): ReactNode {
  const labels = useShellLabels();
  return <TemporaryNavView {...props} labels={labels} />;
}
