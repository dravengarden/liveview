import type { ReadableStore } from "@/_store/store.domain.ts";
import { probeCachedAudio, hostAudioAvailable } from "@/native-host";
import { contentFetch, nativeRefreshManifest, offlineWifiOnly } from "@/native-sync";
import { pwaOfflineAvailable } from "@/pwa";
import { getBlobRecord, hasBlob, noteVoice, putBlob, setPresent } from "@/replica/blobs";
import { retryFill } from "@/replica/sync";
import { enqueueFetch, removeFetch } from "@/replica/worklist";
import { enqueueCacheFromUrl, forgetCacheQueued, onCacheSettled } from "@/replica/media-bridge";
import { remoteUrl } from "@/apiBase";
import { AudioPreloader, DownloadInterrupted } from "./preload";
import { nativeNetworkClass } from "@/connectivity";
import { downloadLimits } from "@/retry-limits.ts";
import type { AudioCacheState, AudioDownload } from "./preload.domain";
import { readAgg } from "@/replica/agg";
import { pathRecordForHash } from "@/replica/manifest";
import { audioCacheWake, downloadPolicy } from "@/signals.ts";

let snapshot: ReadonlyMap<string, AudioCacheState> = new Map();
const listeners = new Set<() => void>();
let notification: ReturnType<typeof setTimeout> | undefined;
function publish(): void {
  if (notification !== undefined) return;
  notification = setTimeout(() => {
    notification = undefined;
    if (snapshot.size === audioPreloader.states.size &&
      [...snapshot].every(([hash, state]) => audioPreloader.states.get(hash) === state)) return;
    snapshot = new Map(audioPreloader.states);
    for (const listener of listeners) listener();
  }, 200);
}

/** Cache state of each audio file the open book wants, by content hash. */
export const audioCacheStates: ReadableStore<ReadonlyMap<string, AudioCacheState>> = {
  get: () => snapshot,
  subscribe: listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

export function audioCacheAvailable(): boolean {
  return hostAudioAvailable() || pwaOfflineAvailable();
}

async function inspect(job: AudioDownload): Promise<{ ready: boolean; bytesToDownload: number }> {
  const marks = await hasBlob(job.marksHash);
  let audio = false;
  if (hostAudioAvailable()) {
    const present = await probeCachedAudio({ hash: job.hash });
    if (present === null) throw new Error("Audio cache probe unavailable");
    audio = present;
  } else if (pwaOfflineAvailable()) {
    const key = new URL(`/api/blob/${job.hash}`, location.origin).href;
    for (const name of ["lv-audio-blobs", "lv-blobs"]) {
      if (await (await caches.open(name)).match(key)) { audio = true; break; }
    }
  }
  await setPresent(job.hash, audio ? 1 : 0);
  if (audio && job.voice !== undefined) await noteVoice(job.hash, job.voice);
  const timing = marks ? undefined : pathRecordForHash(job.marksHash);
  const extra = timing?.kind === "bundle" ? timing.bytes : 0;
  return { ready: audio && marks, bytesToDownload: audio ? extra : job.bytes > 0 ? job.bytes + extra : -1 };
}

async function download(job: AudioDownload): Promise<void> {
  if (!pathRecordForHash(job.marksHash)) await nativeRefreshManifest();
  // The contents snapshot can precede the next DAG refresh after synthesis.
  if (!await getBlobRecord(job.hash)) {
    await putBlob({ hash: job.hash, bytes: job.bytes, kind: "audio", present: 0, pinned: 0, mtime: Date.now() });
  }
  const marks = await contentFetch(`/api/blob/${job.marksHash}`, { cacheFirst: true });
  if (!marks.ok || !await hasBlob(job.marksHash)) throw new Error("Timing is not cached yet");
  const url = remoteUrl(`/api/blob/${job.hash}`);
  const absolute = new URL(url, location.href).href;
  await enqueueFetch(job.hash, absolute);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const wifiOnly = offlineWifiOnly();
    const interrupted = (): boolean => wifiOnly !== offlineWifiOnly() || nativeNetworkClass() === "none";
    const policyChanged = (): void => {
      // Installed native hosts rebuild their URLSession pool when this changes,
      // and intentionally omit completion events for the cancelled old pool.
      if (hostAudioAvailable() && wifiOnly !== offlineWifiOnly()) finish(false);
    };
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      stop();
      unsubscribePolicy();
      forgetCacheQueued(job.hash);
      if (ok) resolve();
      else if (interrupted()) reject(new DownloadInterrupted());
      else reject(new Error("Audio download failed"));
    };
    const stop = onCacheSettled((hash, ok) => {
      if (hash !== job.hash) return;
      finish(ok);
    });
    // Keep the slot until the host reports completion. Its request idle timeout
    // tolerates slow large chapters without starting extra native transfers.
    const unsubscribePolicy = downloadPolicy.subscribe(policyChanged);
    forgetCacheQueued(job.hash);
    if (!enqueueCacheFromUrl(job.hash, absolute, job.bytes)) {
      finish(false);
    }
  });
  await removeFetch(job.hash);
  if (job.voice !== undefined) await noteVoice(job.hash, job.voice);
}

export const audioPreloader = new AudioPreloader({
  inspect, download, usedBytes: async () => (await readAgg("audio")).cachedBytes,
  changed: publish, now: Date.now, yield: () => new Promise(resolve => setTimeout(resolve, 0)),
  wake: () => audioCacheWake.emit(),
  limits: downloadLimits,
});
onCacheSettled(hash => audioPreloader.invalidateHash(hash));

/** Try every failed file again, now. */
export function retryAudioDownloads(): void {
  retryFill();
  audioPreloader.retry();
  void audioPreloader.tick();
}
