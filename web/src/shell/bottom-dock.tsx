// Rows that live deeper in a surface and show in its BottomDock.
//
// These read the nearest dock from a React context. That leaves this file
// without a layer suffix: a View may not call `useContext`, and as a Connector
// DockPortal could not be used by the Connectors that own the rows.

import { type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";

import { type DockSlot, DockSlots } from "./dock-slots.ts";

export { BottomDock, type BottomDockProps } from "./bottom-dock.view.tsx";

/** True inside a dock: rows may portal into it. */
export function useInDock(): boolean {
  return useContext(DockSlots) !== null;
}

/** Render `children` in a slot of the nearest dock; inline when there is no
 *  dock (e.g. a surface whose layout keeps the row elsewhere). */
export function DockPortal({ slot, children }: { readonly slot: DockSlot; readonly children: ReactNode }): ReactNode {
  const slots = useContext(DockSlots);
  if (!slots) return children;
  const target = slots[slot];
  return target ? createPortal(children, target) : null;
}
