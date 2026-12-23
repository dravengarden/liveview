import type { ReactNode } from "react";

import { DetentSheet } from "./detent-sheet.tsx";
import { MobileNavigationDrawerView } from "./mobile-navigation.view.tsx";
import { useShellLabels } from "./shell-labels.tsx";

export function MobileNavigation({
  presentation,
  bottom,
  open,
  onClose,
  children,
}: {
  readonly presentation: "sheet" | "sidebar";
  readonly bottom: boolean;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const labels = useShellLabels();
  if (presentation === "sidebar") {
    return null;
  }
  if (bottom) {
    return (
      <DetentSheet open={open} onClose={onClose} ariaLabel={labels.navigation} peekDetent={false}>
        {children}
      </DetentSheet>
    );
  }
  return (
    <MobileNavigationDrawerView open={open} onClose={onClose}>
      {children}
    </MobileNavigationDrawerView>
  );
}
