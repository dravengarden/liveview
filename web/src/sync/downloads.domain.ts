// Offline downloads: what is stored, what the reader allows, and how the
// storage gauge reads.

import type { AudioPreloadStrategy } from "@/audio/preload.domain";

export type NetworkClass = "wifi" | "cell" | "none" | "unknown";

const MIB = 1_048_576;
const GIB = 1_073_741_824;

export const CAP_PRESETS_GB: readonly number[] = [2, 5, 10, 20, 30, 50];
export const PRELOAD_STRATEGIES: readonly AudioPreloadStrategy[] = ["book", "ahead", "off"];

/** Text and artwork held by the replica. */
export interface StoredContent {
  readonly cached: number;
  readonly total: number;
  readonly cachedBytes: number;
  readonly totalBytes: number;
}

/** Audio held on this device, with the network at the time it was measured. */
export interface StoredAudio {
  readonly usedBytes: number;
  readonly cachedCount: number;
  readonly network: NetworkClass;
}

/** Size of the whole library, from the server's index. */
export interface LibrarySize {
  readonly audioBytes: number;
  readonly audioCount: number;
  readonly textBytes: number;
}

/** Why downloads do not get on: the device is full, or some failed and wait. */
export type DownloadTrouble = "full" | "failing";

/** The last known measurements; a part is null until it was read once. */
export interface DownloadProgress {
  readonly content: StoredContent | null;
  readonly audio: StoredAudio | null;
  readonly library: LibrarySize | null;
  /** Library audio size remembered from an earlier launch, for an instant or
   *  offline gauge target. 0 = never known. */
  readonly rememberedAudioBytes: number;
  /** Audio bytes per second over the last seconds; null = not measured yet. */
  readonly speed: number | null;
  readonly trouble: DownloadTrouble | null;
  /** Audio of this device that the library no longer has. */
  readonly keptAudioBytes: number;
}

/** What this installation can do with the formats in the current library. */
export interface DownloadCapabilities {
  /** Whether anything can be kept for offline reading at all. */
  readonly downloads: boolean;
  /** Downloads live in browser storage, not in the native shell. */
  readonly inBrowser: boolean;
  /** This browser can play the downloaded audio format. */
  readonly browserAudio: boolean;
  /** Running as an installed web app. */
  readonly installed: boolean;
  /** The browser can be asked to protect its storage from eviction. */
  readonly canKeepStorage: boolean;
}

/** The browser's promise about its storage. */
export interface BrowserStorage {
  readonly persistent: boolean;
  readonly quotaBytes: number | null;
}

export interface DownloadGauge {
  readonly usedBytes: number;
  readonly textBytes: number;
  readonly audioBytes: number;
  /** Solid part of the bar: stored, as a share of the limit. */
  readonly usedPct: number;
  /** Tinted part of the bar: what the library needs, up to the limit. */
  readonly targetPct: number;
  /** Everything is stored. */
  readonly complete: boolean;
  /** The reader restricted downloads to Wi-Fi and there is none. */
  readonly waitingForWifi: boolean;
  /** Bytes are actually arriving; the speed is known and positive. */
  readonly speed: number | undefined;
  /** Exact chapter counts; undefined while the library size is unknown. */
  readonly chapters: { readonly done: number; readonly total: number; readonly pct: number } | undefined;
}

export function downloadGauge(
  { content, audio, library, rememberedAudioBytes, speed }: DownloadProgress,
  { capGb, wifiOnly, storesAudio, paused }: {
    readonly capGb: number;
    readonly wifiOnly: boolean;
    readonly storesAudio: boolean;
    readonly paused: boolean;
  },
): DownloadGauge {
  const audioBytes = audio?.usedBytes ?? 0;
  const contentBytes = content?.cachedBytes ?? 0;
  const textBytes = library?.textBytes ? Math.min(contentBytes, library.textBytes) : contentBytes;
  const usedBytes = audioBytes + textBytes;
  const capBytes = capGb * GIB;
  const share = (bytes: number): number =>
    capBytes > 0 ? Math.min(100, Math.round((bytes / capBytes) * 100)) : 0;
  // The library's byte size is an estimate that runs low against the real
  // files, so what is stored bounds the target from below.
  const audioTarget = library?.audioBytes || rememberedAudioBytes;
  const target = Math.max((content?.totalBytes ?? 0) + audioTarget, usedBytes);

  // Completion counts chapters, which is exact; byte estimates drift. The
  // device can briefly hold audio the library has since dropped, so clamp.
  const total = library?.audioCount ?? 0;
  const done = Math.min(audio?.cachedCount ?? 0, total);
  const complete = (!storesAudio || (total > 0 && done >= total)) &&
    (content === null || content.cached >= content.total);
  const waitingForWifi = storesAudio && wifiOnly && !paused &&
    audio !== null && audio.network !== "wifi";
  return {
    usedBytes,
    textBytes,
    audioBytes,
    usedPct: share(usedBytes),
    targetPct: share(target),
    complete,
    waitingForWifi,
    // Claim a download only while bytes move: an idle or unknown state must
    // not read "Downloading · 0 KB/s".
    speed: !complete && !waitingForWifi && speed !== null && speed > 0 ? speed : undefined,
    chapters: total > 0 ? { done, total, pct: Math.round((done / total) * 100) } : undefined,
  };
}

/** Whether a new limit would delete audio that is already stored. */
export function capDeletesDownloads(capGb: number, usedBytes: number): boolean {
  return capGb * GIB < usedBytes;
}

export function formatBytes(bytes: number): string {
  return bytes >= GIB ? `${(bytes / GIB).toFixed(1)} GB` : `${(bytes / MIB).toFixed(0)} MB`;
}

export function formatSpeed(bytesPerSecond: number): string {
  return bytesPerSecond >= MIB
    ? `${(bytesPerSecond / MIB).toFixed(1)} MB/s`
    : `${Math.max(1, Math.round(bytesPerSecond / 1024))} KB/s`;
}
