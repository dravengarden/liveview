// The deterministic frame environment (clock, locale, viewport, theme). It must
// be evaluated before any application module, so preview.tsx imports it first.

import { installEnvironment } from "@construct/core/environment";
import {
  frameGeometry,
  InvalidDevice,
  isDeviceId,
  type Orientation,
  type Shell,
} from "@construct/device-catalogue";

const query = new URLSearchParams(location.search);
const device = query.get("device");
if (device !== null && !isDeviceId(device)) throw new InvalidDevice("Unknown Frame device");

const geometry = device === null ? undefined : frameGeometry(
  device,
  (query.get("orientation") ?? "portrait") as Orientation,
  (query.get("shell") ?? "browser") as Shell,
  devicePixelRatio,
);

export const environment = installEnvironment({
  mode: query.get("mode") === "capture" ? "capture" : "canvas",
  locale: query.get("locale") ?? "en-GB",
  timeZone: query.get("tz") ?? "UTC",
  theme: query.get("theme") === "dark" ? "dark" : "light",
  viewport: geometry?.viewport ??
    { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
});
