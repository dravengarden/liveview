import { createContext } from "react";

/** A row of the dock that content deeper in the surface may fill. */
export type DockSlot = "strip" | "accessory";

/** The slot elements of the nearest BottomDock; null outside every dock, and a
 *  null element until the dock has mounted. */
export const DockSlots = createContext<Readonly<Record<DockSlot, HTMLElement | null>> | null>(null);
