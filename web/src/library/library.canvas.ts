import { canvas, frame, section } from "@construct/core/canvas";
import * as sheets from "./library-sheets.stories.tsx";
import * as shelf from "./library.stories.tsx";

export default canvas({
  title: "Library",
  sections: [
    section("Shelf", [
      frame("Home", shelf.Home, { device: "iphone18Pro" }),
      frame("Home, dark", shelf.Home, { device: "iphone18Pro", theme: "dark" }),
      frame("Home, 中文", shelf.Home, { device: "iphone18Pro", fixture: "chinese" }),
      frame("Home, iPad", shelf.Home, { device: "ipadPro11" }),
      frame("Home, toolbar at the head", shelf.TopToolbar, { device: "ipadPro13" }),
      frame("Authored collections", shelf.AuthoredCollections, { device: "iphone18Pro" }),
      frame("Folder", shelf.Folder, { device: "iphone18Pro" }),
    ]),
    section("Discovery", [
      frame("Search results", shelf.SearchResults, { device: "iphone18Pro" }),
      frame("Filtered", shelf.Filtered, { device: "iphone18Pro" }),
      frame("No results", shelf.NoResults, { device: "iphone18Pro" }),
    ]),
    section("Extremes", [
      frame("Empty", shelf.Empty, { device: "iphone18Pro" }),
      frame("2,000 titles", shelf.Huge, { device: "iphone18Pro" }),
      frame("Offline", shelf.Offline, { device: "iphone18Pro" }),
      frame("Long text", shelf.LongLabels, { device: "iphone18Pro" }),
    ]),
    section("Sheets", [
      frame("Location", sheets.Location, { device: "iphone18Pro" }),
      frame("Sort and filter", sheets.SortFilter, { device: "iphone18Pro" }),
      frame("Sort and filter, iPad", sheets.SortFilter, { device: "ipadPro11" }),
      frame("Many facets", sheets.HugeFacets, { device: "iphone18Pro" }),
      frame("Organizer", sheets.Organizer, { device: "iphone18Pro" }),
      frame("Organizer, dark", sheets.Organizer, { device: "iphone18Pro", theme: "dark" }),
      frame("Organizer, not loaded", sheets.OrganizerUnavailable, { device: "iphone18Pro" }),
      frame("Organizer, many titles", sheets.HugeOrganizer, { device: "iphone18Pro" }),
      frame("Organizer, change refused", sheets.OrganizerRefused, { device: "iphone18Pro" }),
    ]),
  ],
});
