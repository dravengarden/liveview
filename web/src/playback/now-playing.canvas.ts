import { canvas, frame, section } from "@construct/core/canvas";
import {
  Rail,
  RailLoading,
  RailPaused,
  RailReady,
  Row,
  RowBuffering,
  RowEmpty,
  RowHuge,
  RowVerbose,
  ShelfArtwork,
} from "./now-playing.stories.tsx";

export default canvas({
  title: "Now playing",
  sections: [
    section("Dock row", [
      frame("Playing", Row, { device: "iphone18Pro" }),
      frame("Playing, dark", Row, { device: "iphone18Pro", theme: "dark" }),
      frame("Playing, 中文", Row, { device: "iphone18Pro", fixture: "chinese" }),
      frame("Playing, iPad", Row, { device: "ipadPro11" }),
      frame("Playing, desktop", Row, { device: "desktop-1280" }),
      frame("Nothing playing", RowEmpty, { device: "iphone18Pro" }),
      frame("Huge", RowHuge, { device: "iphone18Pro" }),
      frame("Buffering", RowBuffering, { device: "iphone18Pro" }),
      frame("Long text", RowVerbose, { device: "iphone18Pro" }),
    ]),
    section("Shelf", [frame("Playing artwork", ShelfArtwork, { device: "iphone18Pro" })]),
    section("Workspace rail", [
      frame("Ready", RailReady, { device: "iphone18Pro" }),
      frame("Ready, desktop", RailReady, { device: "desktop-1280" }),
      frame("Playing", Rail, { device: "iphone18Pro" }),
      frame("Paused", RailPaused, { device: "iphone18Pro" }),
      frame("Loading", RailLoading, { device: "iphone18Pro" }),
    ]),
  ],
});
