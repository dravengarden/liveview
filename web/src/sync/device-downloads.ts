import { onPathIndexAdopted } from "@/replica/path-index.ts";
// The Downloads service of this device: the replica, the browser's storage and
// the stored preferences behind one interface.

import { type Context, Effect } from "effect";
import { retryAudioDownloads } from "@/audio/cache.ts";
import { audioPreloadStrategy, setAudioPreloadStrategy } from "@/audio/preload.ts";
import { nativeNetworkClass, onNativeNetworkClass } from "@/connectivity.ts";
import {
  contentFetch,
  ensureAutoSync,
  nativeCacheStats,
  offlineDownloadsAvailable,
  offlineWifiOnly,
  setOfflineWifiOnly,
} from "@/native-sync.ts";
import {
  installedPwa,
  pwaAudioSupported,
  pwaDownloadsEnabled,
  pwaOfflineAvailable,
  setPwaDownloadsEnabled,
} from "@/pwa.ts";
import {
  evictUnpinnedAudioToFit,
  keptAudioBytes,
  loadPolicy,
  persistPolicy,
  removeKeptAudio,
  replicaStats,
  storageFull,
} from "@/replica/mod.ts";
import { CAP_GB_KEY, DEFAULT_CAP_GB } from "@/replica/schema.domain.ts";
import { downloadLimits } from "@/retry-limits.ts";
import { downloadPolicy } from "@/signals.ts";
import { createBrowserStorage } from "./browser-storage.ts";
import { createDownloadMonitor } from "./download-monitor.ts";
import type { LibrarySize } from "./downloads.domain.ts";
import { preferenceStores } from "./preference-store.ts";
import { type Downloads, StorageDeclined } from "./sync.service.ts";
import { watching } from "./watching.ts";

// Library audio bytes, so the gauge has a target before /api/sizes answers.
const TOTAL_KEY = "lv.offline.audioTotalBytes";

/** The precomputed totals, a tiny response; the DAG itself is megabytes.
 *  Network first, so a deploy's new totals show. */
async function librarySize(): Promise<LibrarySize> {
  const response = await contentFetch("/api/sizes?body=2");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const sizes = await response.json() as {
    audio_bytes?: number;
    audio_count?: number;
    text_bytes?: number;
  };
  return {
    audioBytes: sizes.audio_bytes ?? 0,
    audioCount: sizes.audio_count ?? 0,
    textBytes: sizes.text_bytes ?? 0,
  };
}

function storedCapGb(): number {
  return Number(globalThis.localStorage?.getItem(CAP_GB_KEY) ?? DEFAULT_CAP_GB) || DEFAULT_CAP_GB;
}

function applyCap(capGb: number): void {
  globalThis.localStorage?.setItem(CAP_GB_KEY, String(capGb));
  const policy = loadPolicy();
  // Announce the new limit only once the audio over it is gone.
  void persistPolicy(policy)
    .then(() => evictUnpinnedAudioToFit(policy.capBytes))
    .then(() => downloadPolicy.emit());
}

export function deviceDownloads(): Context.Service.Shape<typeof Downloads> {
  const inBrowser = pwaOfflineAvailable();
  const monitor = createDownloadMonitor({
    content: async () => {
      const { cached, total, cb, tb } = await nativeCacheStats();
      return { cached, total, cachedBytes: cb, totalBytes: tb };
    },
    audio: async () => {
      const { audioBytes, audioCached } = await replicaStats();
      return { usedBytes: audioBytes, cachedCount: audioCached };
    },
    trouble: () => {
      if (storageFull.get()) return "full";
      return downloadLimits.waiting(Date.now()) ? "failing" : null;
    },
    keptAudioBytes,
    librarySize,
    network: nativeNetworkClass,
    onNetwork: onNativeNetworkClass,
    fill: ensureAutoSync,
    rememberedAudioBytes: Number(globalThis.localStorage?.getItem(TOTAL_KEY) ?? 0) || 0,
    rememberAudioBytes: (bytes) => globalThis.localStorage?.setItem(TOTAL_KEY, String(bytes)),
  });
  const preferences = preferenceStores();
  const browserStorage = createBrowserStorage(() => navigator.storage);
  const capabilities = {
    downloads: offlineDownloadsAvailable(),
    inBrowser,
    installed: installedPwa(),
    canKeepStorage: typeof navigator.storage?.persist === "function",
  };
  // The service can start before the first manifest arrives.
  const supported = { ...capabilities, browserAudio: true };
  const unsupported = { ...capabilities, browserAudio: false };
  return {
    capabilities: {
      get: () => inBrowser && pwaAudioSupported() ? supported : unsupported,
      subscribe: onPathIndexAdopted,
    },
    progress: monitor.progress,
    watch: watching(() => {
      preferences.reread();
      return monitor.watch();
    }),
    capGb: preferences.store(storedCapGb, applyCap),
    wifiOnly: preferences.store(offlineWifiOnly, setOfflineWifiOnly),
    strategy: preferences.store(audioPreloadStrategy, (strategy) => {
      setAudioPreloadStrategy(strategy);
      void persistPolicy(loadPolicy());
    }),
    browserDownloads: preferences.store(pwaDownloadsEnabled, (on) => {
      setPwaDownloadsEnabled(on);
      void persistPolicy(loadPolicy());
    }),
    browserStorage: browserStorage.state,
    retry: Effect.sync(retryAudioDownloads),
    // On a failure the panel still shows the audio, and the button.
    removeKeptAudio: Effect.promise(() => removeKeptAudio().catch(() => undefined)),
    inspectBrowserStorage: Effect.sync(browserStorage.inspect),
    keepBrowserStorage: Effect.tryPromise({
      try: browserStorage.keep,
      catch: () => new StorageDeclined(),
    }).pipe(
      Effect.flatMap((kept) => kept ? Effect.void : Effect.fail(new StorageDeclined())),
    ),
  };
}
