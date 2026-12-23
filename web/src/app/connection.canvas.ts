import { canvas, frame, section } from "@construct/core/canvas";
import {
  Empty,
  LongLabels,
  LongUpdateLabel,
  Offline,
  Reconnected,
  Update,
  UpdateRetry,
} from "./connection.stories.tsx";

export default canvas({
  title: "Connection status",
  sections: [
    section("Server reachability", [
      frame("Connected", Empty, { device: "iphone18Pro" }),
      frame("Offline", Offline, { device: "iphone18Pro" }),
      frame("Offline, dark", Offline, { device: "iphone18Pro", theme: "dark" }),
      frame("Offline, 中文", Offline, { device: "iphone18Pro", fixture: "chinese" }),
      frame("Reconnected", Reconnected, { device: "iphone18Pro" }),
      frame("Offline, iPad", Offline, { device: "ipadPro11" }),
      frame("Offline, desktop", Offline, { device: "desktop-1280" }),
      frame("Offline, long text", LongLabels, { device: "iphone18Pro" }),
    ]),
    section("Reader update", [
      frame("Waiting for a tap", Update, { device: "iphone18Pro" }),
      frame("Waiting for a tap, desktop", Update, { device: "desktop-1280" }),
      frame("Failed, tap to retry", UpdateRetry, { device: "iphone18Pro" }),
      frame("Long text", LongUpdateLabel, { device: "iphone18Pro" }),
    ]),
  ],
});
