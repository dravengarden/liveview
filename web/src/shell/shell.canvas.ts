import { canvas, frame, section } from "@construct/core/canvas";
import { Broken, Empty, Gallery, Huge, LongLabels, Single } from "./lightbox.stories.tsx";
import {
  CheckFailed,
  HugeNotes,
  Mandatory,
  Newer,
  StoreUnavailable,
  UpToDate,
} from "./native-release-update.stories.tsx";
import {
  Dock,
  DockEmpty,
  Drawer,
  DrawerEmpty,
  DrawerHuge,
  LongText,
  Reader,
  Sheet as NavigationSheet,
  TopDrawer,
} from "./navigation.stories.tsx";
import {
  Detent,
  DetentEmpty,
  DetentFromTop,
  DetentHuge,
  SettingsHuge,
  SettingsRows,
  Sheet,
  SheetCover,
  SheetEmpty,
  SheetHuge,
  SheetLongText,
  SheetStack,
} from "./sheets.stories.tsx";

const phone = { device: "iphone18Pro" } as const;
const tablet = { device: "ipadPro11" } as const;

export default canvas({
  title: "Shell",
  sections: [
    section("Sheets", [
      frame("Detent sheet", Detent, phone),
      frame("Detent sheet, dark", Detent, { ...phone, theme: "dark" }),
      frame("Empty", DetentEmpty, phone),
      frame("Huge", DetentHuge, phone),
      frame("From the top", DetentFromTop, phone),
      frame("Bottom sheet", Sheet, phone),
      frame("Bottom sheet, iPad", Sheet, tablet),
      frame("Bottom sheet, empty", SheetEmpty, phone),
      frame("Bottom sheet, huge", SheetHuge, phone),
      frame("Cover", SheetCover, phone),
      frame("Long text", SheetLongText, phone),
      frame("Stacked", SheetStack, phone),
      frame("Settings", SettingsRows, phone),
      frame("Settings, iPad", SettingsRows, tablet),
      frame("Settings, huge", SettingsHuge, phone),
    ]),
    section("Navigation", [
      frame("Closed", Reader, phone),
      frame("Closed, iPad", Reader, tablet),
      frame("Drawer", Drawer, phone),
      frame("Drawer, dark", Drawer, { ...phone, theme: "dark" }),
      frame("Drawer, iPad", Drawer, tablet),
      frame("Closed, 中文", Reader, { ...phone, fixture: "chinese" }),
      frame("Drawer, empty", DrawerEmpty, phone),
      frame("Drawer, huge", DrawerHuge, phone),
      frame("Sheet over a bottom bar", NavigationSheet, phone),
      frame("Drawer under a top bar", TopDrawer, phone),
      frame("Navigation, long text", LongText, phone),
      frame("Dock with every row", Dock, phone),
      frame("Dock without rows", DockEmpty, phone),
    ]),
    section("Lightbox", [
      frame("Gallery", Gallery, phone),
      frame("Gallery, dark", Gallery, { ...phone, theme: "dark" }),
      frame("Gallery, iPad", Gallery, tablet),
      frame("Single figure", Single, phone),
      frame("No figure", Empty, phone),
      frame("250 figures", Huge, phone),
      frame("Unreadable figure", Broken, phone),
      frame("Long labels", LongLabels, phone),
    ]),
    section("Native release", [
      frame("Newer version", Newer, phone),
      frame("Newer version, dark", Newer, { ...phone, theme: "dark" }),
      frame("Mandatory", Mandatory, phone),
      frame("Huge notes", HugeNotes, phone),
      frame("Up to date", UpToDate, phone),
      frame("Check failed", CheckFailed, phone),
      frame("Store unavailable", StoreUnavailable, phone),
    ]),
  ],
});
