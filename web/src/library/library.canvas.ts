import { canvas, frame, section } from "@construct/core/canvas";
import {
  HugeFacets as SheetsHugeFacets,
  HugeOrganizer as SheetsHugeOrganizer,
  Location as SheetsLocation,
  Organizer as SheetsOrganizer,
  OrganizerRefused as SheetsOrganizerRefused,
  OrganizerUnavailable as SheetsOrganizerUnavailable,
  SortFilter as SheetsSortFilter,
} from "./library-sheets.stories.tsx";
import {
  AuthoredCollections as ShelfAuthoredCollections,
  Empty as ShelfEmpty,
  Filtered as ShelfFiltered,
  Folder as ShelfFolder,
  Home as ShelfHome,
  Huge as ShelfHuge,
  LongLabels as ShelfLongLabels,
  NoResults as ShelfNoResults,
  Offline as ShelfOffline,
  SearchResults as ShelfSearchResults,
  TopToolbar as ShelfTopToolbar,
} from "./library.stories.tsx";

export default canvas({
  title: "Library",
  sections: [
    section("Shelf", [
      frame("Home", ShelfHome, { device: "iphone18Pro" }),
      frame("Home, dark", ShelfHome, { device: "iphone18Pro", theme: "dark" }),
      frame("Home, 中文", ShelfHome, { device: "iphone18Pro", fixture: "chinese" }),
      frame("Home, iPad", ShelfHome, { device: "ipadPro11" }),
      frame("Home, desktop", ShelfHome, { device: "desktop-1280" }),
      frame("Home, toolbar at the head", ShelfTopToolbar, { device: "ipadPro13" }),
      frame("Authored collections", ShelfAuthoredCollections, { device: "iphone18Pro" }),
      frame("Folder", ShelfFolder, { device: "iphone18Pro" }),
      frame("Folder, desktop", ShelfFolder, { device: "desktop-1280" }),
    ]),
    section("Discovery", [
      frame("Search results", ShelfSearchResults, { device: "iphone18Pro" }),
      frame("Filtered", ShelfFiltered, { device: "iphone18Pro" }),
      frame("No results", ShelfNoResults, { device: "iphone18Pro" }),
    ]),
    section("Extremes", [
      frame("Empty", ShelfEmpty, { device: "iphone18Pro" }),
      frame("2,000 titles", ShelfHuge, { device: "iphone18Pro" }),
      frame("Offline", ShelfOffline, { device: "iphone18Pro" }),
      frame("Long text", ShelfLongLabels, { device: "iphone18Pro" }),
    ]),
    section("Sheets", [
      frame("Location", SheetsLocation, { device: "iphone18Pro" }),
      frame("Sort and filter", SheetsSortFilter, { device: "iphone18Pro" }),
      frame("Sort and filter, iPad", SheetsSortFilter, { device: "ipadPro11" }),
      frame("Sort and filter, desktop", SheetsSortFilter, { device: "desktop-1280" }),
      frame("Many facets", SheetsHugeFacets, { device: "iphone18Pro" }),
      frame("Organizer", SheetsOrganizer, { device: "iphone18Pro" }),
      frame("Organizer, dark", SheetsOrganizer, { device: "iphone18Pro", theme: "dark" }),
      frame("Organizer, desktop", SheetsOrganizer, { device: "desktop-1280" }),
      frame("Organizer, not loaded", SheetsOrganizerUnavailable, { device: "iphone18Pro" }),
      frame("Organizer, many titles", SheetsHugeOrganizer, { device: "iphone18Pro" }),
      frame("Organizer, many titles, desktop", SheetsHugeOrganizer, { device: "desktop-1280" }),
      frame("Organizer, change refused", SheetsOrganizerRefused, { device: "iphone18Pro" }),
    ]),
  ],
});
