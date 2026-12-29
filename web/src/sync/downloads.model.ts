import { tracked } from "@construct/runtime";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { AppRuntime } from "@/app-runtime.ts";
import { serviceAtom, storeAtom, writableStoreAtom } from "@/app/store-atom.ts";
import { derivedAtom } from "./derived-atom.ts";
import { downloadGauge } from "./downloads.domain.ts";
import { Downloads } from "./sync.service.ts";
import { whileMounted } from "./while-mounted.ts";

export const downloadCapabilities = serviceAtom(
  "download capabilities",
  Effect.map(Downloads, (s) => s.capabilities),
);

export const downloadCapGb = writableStoreAtom("download limit", Effect.map(Downloads, (s) => s.capGb));
export const downloadWifiOnly = writableStoreAtom(
  "Wi-Fi only",
  Effect.map(Downloads, (s) => s.wifiOnly),
);
export const preloadStrategy = writableStoreAtom(
  "audio preloading",
  Effect.map(Downloads, (s) => s.strategy),
);
export const browserDownloads = writableStoreAtom(
  "browser downloads",
  Effect.map(Downloads, (s) => s.browserDownloads),
);

const progress = storeAtom("download progress", Effect.map(Downloads, (s) => s.progress));

/** Whether this device keeps audio offline: the shell always, a browser only
 *  when it can play the downloaded format. */
export const storesAudio = Atom.make((get) => {
  const { inBrowser, browserAudio } = get(downloadCapabilities);
  return !inBrowser || browserAudio;
});

export const gauge = derivedAtom((get) =>
  downloadGauge(get(progress), {
    capGb: get(downloadCapGb),
    wifiOnly: get(downloadWifiOnly),
    storesAudio: get(storesAudio),
    paused: get(downloadCapabilities).inBrowser && !get(browserDownloads),
  })
);
/** Measures the gauge. Mount it only while the panel is on screen; downloading
 *  itself never depends on it. */
export const watchDownloads = whileMounted(
  "measure downloads",
  Effect.map(Downloads, (s) => s.watch),
);

export const downloadTrouble = Atom.make((get) => get(progress).trouble);
export const keptAudioBytes = Atom.make((get) => get(progress).keptAudioBytes);
export const retryDownloads = AppRuntime.fn((_: void) =>
  tracked("retry downloads", Effect.flatMap(Downloads, (s) => s.retry))
);
export const removeKeptAudio = AppRuntime.fn((_: void) =>
  tracked("remove kept audio", Effect.flatMap(Downloads, (s) => s.removeKeptAudio))
);

export const browserStorage = storeAtom(
  "browser storage",
  Effect.map(Downloads, (s) => s.browserStorage),
);
export const inspectBrowserStorage = AppRuntime.atom(
  tracked("inspect browser storage", Effect.flatMap(Downloads, (s) => s.inspectBrowserStorage)),
);
/** Ask the browser to keep the downloads; a failure means it declined. */
export const keepBrowserStorage = AppRuntime.fn((_: void) =>
  tracked("keep browser storage", Effect.flatMap(Downloads, (s) => s.keepBrowserStorage))
);
