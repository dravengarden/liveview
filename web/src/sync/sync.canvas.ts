import { canvas, frame, section } from "@construct/core/canvas";
import {
  Details,
  Empty,
  FailedDetails,
  HugeDetails,
  HugeReader,
  LongText,
  Reader,
  Shelf,
} from "./sync.stories.tsx";

export default canvas({
  title: "Sync status",
  sections: [
    section("Strip", [
      frame("Shelf", Shelf, { device: "iphone18Pro" }),
      frame("Shelf, dark", Shelf, { device: "iphone18Pro", theme: "dark" }),
      frame("Shelf, desktop", Shelf, { device: "desktop-1280" }),
      frame("Reader", Reader, { device: "iphone18Pro" }),
      frame("Reader, 中文", Reader, { device: "iphone18Pro", fixture: "chinese" }),
      frame("Reader, huge book", HugeReader, { device: "iphone18Pro" }),
      frame("Reader, iPad", Reader, { device: "ipadPro11" }),
      frame("Nothing to report", Empty, { device: "iphone18Pro" }),
    ]),
    section("Details", [
      frame("Generating and saving", Details, { device: "iphone18Pro" }),
      frame("Generating, dark", Details, { device: "iphone18Pro", theme: "dark" }),
      frame("Generating and saving, desktop", Details, { device: "desktop-1280" }),
      frame("Huge queue", HugeDetails, { device: "iphone18Pro" }),
      frame("Failed chapters", FailedDetails, { device: "iphone18Pro" }),
      frame("Long text", LongText, { device: "iphone18Pro" }),
    ]),
  ],
});
