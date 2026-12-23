import type { ProgressEntry } from "./types/content.domain.ts";

/** Merge progress rows into the local scroll cache without regressing a newer
 *  position. `newestAt` holds when the known position of a path was written: a
 *  row older than that is stale. It may come from the last-good local copy, or
 *  from the server before this device's debounced or queued write landed. */
export function seedScrollCache(
  ratios: Map<string, number>,
  newestAt: Map<string, number>,
  rows: readonly ProgressEntry[],
): void {
  for (const r of rows) {
    if ((newestAt.get(r.path) ?? -Infinity) > r.updated_at) continue;
    ratios.set(r.path, r.scroll);
    newestAt.set(r.path, r.updated_at);
  }
}
