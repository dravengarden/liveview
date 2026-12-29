import { nativeNetworkClass, onNativeNetworkClass } from "@/connectivity";
import { offlineWifiOnly } from "@/native-sync";
import { pwaAudioSupported, pwaDownloadsEnabled, pwaOfflineAvailable } from "@/pwa";
import { onPathIndexAdopted, pathRecordForHash } from "@/replica/manifest";
import { capBytesPref } from "@/replica/policy";
import { audioCacheWake, downloadPolicy } from "@/signals.ts";
import type { BookAudioPlan } from "./book-plan.domain";
import { audioCacheAvailable, audioPreloader } from "./cache";
import { type AudioPreloader, audioPreloadStrategy } from "./preload";
import { mobileDataAllowed } from "./mobile-data";
import { type AudioDownloadEnvironment, audioPreloadPlan } from "./preload.domain";

type Preloader = Pick<
  AudioPreloader,
  "configure" | "invalidate" | "nextWakeDelay" | "pause" | "tick"
>;

function downloadsBlocked(): AudioDownloadEnvironment["blocked"] {
  const net = nativeNetworkClass();
  if (pwaOfflineAvailable() && (!pwaDownloadsEnabled() || !pwaAudioSupported())) return "paused";
  if (net === "none") return "waiting-network";
  return offlineWifiOnly() && net !== "wifi" ? "waiting-wifi" : null;
}

/** Drives one preloader from the plan that was started last. An earlier plan is
 *  released after its successor has started, so it may only stop itself: it must
 *  not reconfigure or pause the preloader the successor already owns. */
export function bookPreloadDriver(preloader: Preloader, available: () => boolean) {
  let owner: symbol | undefined;
  return (plan: BookAudioPlan): () => void => {
    if (!available()) return () => undefined;
    const self = Symbol("book audio plan");
    owner = self;
    const configure = (): void => {
      const jobs = plan.jobs.flatMap((job) => {
        const resource = pathRecordForHash(job.hash);
        if (pwaOfflineAvailable() && !pwaAudioSupported(resource?.mime ?? "audio/x-caf")) return [];
        return [{ ...job, bytes: job.bytes || resource?.bytes || 0 }];
      });
      const book = plan.paths[0]?.split("/", 1)[0] ?? "";
      const onRequest = nativeNetworkClass() === "cell" && !mobileDataAllowed(book);
      const { order, later } = audioPreloadPlan(plan.paths, plan.focus, audioPreloadStrategy(), onRequest);
      preloader.configure(jobs, order, { blocked: downloadsBlocked(), capBytes: capBytesPref(), later });
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      clearTimeout(timer);
      if (owner !== self || document.hidden) return;
      void preloader.tick().then(() => {
        if (owner !== self) return;
        const delay = preloader.nextWakeDelay();
        if (delay !== null) timer = setTimeout(tick, delay);
      }).catch(() => { if (owner === self) timer = setTimeout(tick, 5000); });
    };
    const wake = (): void => {
      if (owner !== self) return;
      clearTimeout(timer);
      timer = setTimeout(tick, 200);
    };
    const policy = (): void => {
      if (owner !== self) return;
      configure();
      tick();
    };
    const foreground = (): void => {
      if (owner !== self || document.hidden) return;
      preloader.invalidate();
      policy();
    };
    policy();
    const unsubscribeNetwork = onNativeNetworkClass(policy);
    const unsubscribeIndex = onPathIndexAdopted(() => {
      // A new manifest names new files; it does not make an old one downloadable.
      if (owner === self) policy();
    });
    const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
    connection?.addEventListener("change", policy);
    document.addEventListener("visibilitychange", foreground);
    const unsubscribeWake = audioCacheWake.subscribe(wake);
    const unsubscribePolicy = downloadPolicy.subscribe(policy);
    for (const event of ["online", "offline"]) globalThis.addEventListener(event, policy);
    return () => {
      clearTimeout(timer);
      unsubscribeNetwork();
      unsubscribeIndex();
      connection?.removeEventListener("change", policy);
      document.removeEventListener("visibilitychange", foreground);
      unsubscribeWake();
      unsubscribePolicy();
      for (const event of ["online", "offline"]) globalThis.removeEventListener(event, policy);
      if (owner !== self) return;
      owner = undefined;
      preloader.pause();
    };
  };
}

export const startBookPreload = bookPreloadDriver(audioPreloader, audioCacheAvailable);
