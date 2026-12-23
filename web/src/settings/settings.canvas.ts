import { canvas, frame, section } from "@construct/core/canvas";
import {
  AudioQueue,
  AudioQueueUnreachable,
  Downloads,
  DownloadsFull,
  DownloadsOffline,
  Empty,
  LegacyValues,
  LongText,
  Screen,
  StorageDeclined,
} from "./settings.stories.tsx";
import * as Theme from "./theme.stories.tsx";

export default canvas({
  title: "Settings",
  sections: [
    section("Screen", [
      frame("Preferences", Screen, { device: "iphone18Pro" }),
      frame("Preferences, dark", Screen, { device: "iphone18Pro", theme: "dark" }),
      frame("Preferences, 中文", Screen, { device: "iphone18Pro", fixture: "chinese" }),
      frame("Preferences, iPad", Screen, { device: "ipadPro11" }),
      frame("Nothing generated yet", Empty, { device: "iphone18Pro" }),
      frame("Values from an old version", LegacyValues, { device: "iphone18Pro" }),
      frame("Long text", LongText, { device: "iphone18Pro" }),
    ]),
    section("Downloads", [
      frame("Downloading", Downloads, { device: "iphone18Pro" }),
      frame("Downloading, dark", Downloads, { device: "iphone18Pro", theme: "dark" }),
      frame("Everything stored", Downloads, {
        device: "iphone18Pro",
        fixture: "everything-stored",
      }),
      frame("Nothing stored", Downloads, { device: "iphone18Pro", fixture: "nothing-stored" }),
      frame("Huge library", Downloads, { device: "iphone18Pro", fixture: "huge-library" }),
      frame("Installed web app", Downloads, { device: "iphone18Pro", fixture: "in-browser" }),
      frame("Offline, Wi-Fi only", DownloadsOffline, { device: "iphone18Pro" }),
      frame("Storage full", DownloadsFull, { device: "iphone18Pro" }),
      frame("Storage not protected", StorageDeclined, { device: "iphone18Pro" }),
    ]),
    section("Audio queue", [
      frame("Running", AudioQueue, { device: "iphone18Pro" }),
      frame("Server unreachable", AudioQueueUnreachable, { device: "iphone18Pro" }),
    ]),
    section("Theme", [
      frame("Classic", Theme.Light, { device: "iphone18Pro" }),
      frame("Classic, dark", Theme.Dark, { device: "iphone18Pro" }),
      frame("Warm", Theme.Warm, { device: "iphone18Pro" }),
      frame("Warm, dark", Theme.WarmNight, { device: "iphone18Pro" }),
      frame("Empty, dark system", Theme.Empty, { device: "iphone18Pro" }),
    ]),
  ],
});
