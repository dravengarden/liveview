// Book audio preloading vocabulary and the chapter priority order.

export type AudioPreloadStrategy = "book" | "ahead" | "off";

export type AudioCacheState =
  | "checking" | "cached" | "queued" | "downloading" | "not-cached"
  | "waiting-network" | "waiting-wifi" | "paused" | "storage-full" | "failed";

export interface AudioDownload {
  path: string;
  hash: string;
  marksHash: string;
  bytes: number;
  voice?: string;
}

/** Keep unavailable chapters in the spine: lookahead means chapters, not files. */
export function audioPreloadOrder(paths: readonly string[], focus: string | null, strategy: AudioPreloadStrategy): string[] {
  if (strategy === "off" || paths.length === 0) return [];
  const at = Math.max(0, paths.indexOf(focus ?? ""));
  const near = paths.slice(at, at + 3);
  if (strategy === "ahead") return near;
  return [...new Set([...near, ...paths.slice(Math.max(0, at - 1), at),
    ...paths.slice(at + 3), ...paths.slice(0, Math.max(0, at - 1)).reverse()])];
}

export interface AudioDownloadEnvironment {
  blocked: "waiting-network" | "waiting-wifi" | "paused" | null;
  capBytes: number;
}
