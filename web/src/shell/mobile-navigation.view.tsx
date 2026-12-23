import { Drawer } from "@mui/material";
import type { ReactNode } from "react";

/** Temporary navigation of a top bar: a drawer that slides down from under it. */
export function MobileNavigationDrawerView({
  open,
  onClose,
  children,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Drawer
      anchor="top"
      open={open}
      onClose={onClose}
      ModalProps={{ keepMounted: true }}
      slotProps={{
        paper: {
          sx: {
            maxHeight: "85dvh",
            pt: "env(safe-area-inset-top, 0px)",
            display: "flex",
            flexDirection: "column",
          },
        },
      }}
    >
      {children}
    </Drawer>
  );
}
