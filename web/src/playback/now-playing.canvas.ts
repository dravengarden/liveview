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
} from "./now-playing.stories.tsx";

const phone = { device: "iphone18Pro" } as const;

export default canvas({
  title: "Now playing",
  sections: [
    section("Dock row", [
      frame("Playing", Row, phone),
      frame("Playing, dark", Row, { ...phone, theme: "dark" }),
      frame("Playing, 中文", Row, { ...phone, fixture: "chinese" }),
      frame("Playing, iPad", Row, { device: "ipadPro11" }),
      frame("Nothing playing", RowEmpty, phone),
      frame("Huge", RowHuge, phone),
      frame("Buffering", RowBuffering, phone),
      frame("Long text", RowVerbose, phone),
    ]),
    section("Workspace rail", [
      frame("Ready", RailReady, phone),
      frame("Playing", Rail, phone),
      frame("Paused", RailPaused, phone),
      frame("Loading", RailLoading, phone),
    ]),
  ],
});
