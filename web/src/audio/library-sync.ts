import {
  ensureAutoSync,
  nativeAudioIndex,
  nativeRefreshManifest,
  offlineDownloadsAvailable,
  offlineWifiOnly,
} from "@/native-sync";
import { setAllowsCellular } from "@/native-audio";
import { contentFetch } from "@/native-sync";
import { pwaAudioSupported, pwaDownloadsEnabled, pwaNetworkAvailable, pwaOfflineAvailable } from "@/pwa";
import { ingestDag } from "@/audioMediaIndex";
import { onPathIndexAdopted } from "@/replica/manifest.ts";
import { downloadPolicy } from "@/signals.ts";
import {
  evictUnpinnedAudioToFit,
  libraryEvicted,
  loadPolicy,
  pauseReplicaFill,
  persistPolicy,
} from "@/replica/mod.ts";

// Mirror of the storage budget's key (`CAP_GB_KEY`; the Settings → Downloads
// "Max storage" select writes it). Read live each tick so a change takes effect
// without a relaunch.
const MAX_KEY = "lv.offline.maxGB";
const AUDIO_INDEX_ROOT_KEY = "lv.audio.indexRoot";
function maxBytes(): number {
  const gb = Number(globalThis.localStorage?.getItem(MAX_KEY) ?? "20") || 20;
  return gb * 1_073_741_824;
}

/**
 * Drive the offline AUDIO preload from APP level, so the download runs whenever
 * the app is open — NOT only while the Settings → Downloads panel is mounted.
 *
 * TS owns pin/LRU/cap and the persisted worklist. Native only enqueues
 * `cacheFromUrl` (bounded 6-wide `.default` pool). Those sessions suspend when
 * the app backgrounds — that is the accepted ceiling; do not claim background
 * URLSession continuation.
 */
export function startLibraryAudioSync(): () => void {
  if (!offlineDownloadsAvailable()) return () => undefined;
  let cancelled = false;
  const warmedManifests = new Set<string>();
  let refreshing = false;

  setAllowsCellular({ on: !offlineWifiOnly() });

  const refreshWorkingSet = async (): Promise<void> => {
    if (cancelled || refreshing) return;
    refreshing = true;
    try {
      const root = await nativeRefreshManifest();
      const policy = loadPolicy();
      policy.capBytes = maxBytes();
      policy.wifiOnly = offlineWifiOnly();
      await persistPolicy(policy);
      setAllowsCellular({ on: !policy.wifiOnly });
      const downloadsOn = !pwaOfflineAvailable() || pwaDownloadsEnabled();
      if (downloadsOn && (!pwaOfflineAvailable() || pwaAudioSupported())) {
        await evictUnpinnedAudioToFit(policy.capBytes);
      }
      // Re-ingest the hydrated DAG index on every foreground. Older installs
      // already have hashes in localStorage but not the newer byte lengths;
      // waiting for a Merkle-root change would leave those entries unmigrated.
      const resources = await nativeAudioIndex();
      if (cancelled) return;
      ingestDag(resources);
      // Lazy browser reads still need current hash metadata. They do not need
      // a corpus-wide pass over every book manifest until downloads are on.
      if (!downloadsOn) return;
      if (
        !root ||
        globalThis.localStorage?.getItem(AUDIO_INDEX_ROOT_KEY) === root
      ) {
        return;
      }
      globalThis.localStorage?.setItem(AUDIO_INDEX_ROOT_KEY, root);
      const slugs = [
        ...new Set(resources.map((r) => r.path.split("/")[0] ?? "")),
      ].filter((s) => s.length > 0 && !warmedManifests.has(s));
      for (const slug of slugs) {
        if (cancelled) break;
        warmedManifests.add(slug);
        await contentFetch(`/api/manifest/${encodeURIComponent(slug)}`)
          .catch(() => undefined);
      }
    } catch {
      /* offline / transient — retried on the next foreground */
    } finally {
      refreshing = false;
    }
  };

  // The manifest says what to download, so every one of them starts the text
  // fill: the first of a new device too, whoever fetched it.
  const ensureTextSync = (): void => {
    if (!cancelled) void ensureAutoSync();
  };
  const unsubscribeManifest = onPathIndexAdopted(ensureTextSync);

  // The books were warmed for a library that is gone.
  if (libraryEvicted.get()) globalThis.localStorage?.removeItem(AUDIO_INDEX_ROOT_KEY);
  // What an earlier run left missing does not wait for the server's manifest.
  ensureTextSync();
  void refreshWorkingSet();

  const onVisible = (): void => {
    if (globalThis.document?.visibilityState === "visible") {
      void refreshWorkingSet().then(ensureTextSync);
    }
  };
  globalThis.document?.addEventListener("visibilitychange", onVisible);
  const onPolicy = (): void => {
    if (pwaOfflineAvailable() && (!pwaDownloadsEnabled() || !pwaNetworkAvailable())) pauseReplicaFill();
    void refreshWorkingSet().then(ensureTextSync);
  };
  const unsubscribePolicy = downloadPolicy.subscribe(onPolicy);
  globalThis.addEventListener("online", onPolicy);
  return () => {
    cancelled = true;
    unsubscribeManifest();
    globalThis.document?.removeEventListener("visibilitychange", onVisible);
    unsubscribePolicy();
    globalThis.removeEventListener("online", onPolicy);
  };
}
