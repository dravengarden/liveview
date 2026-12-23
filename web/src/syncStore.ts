// The client's view of background work — audio generation (the `/api/tasks`
// rollup + live `chapter-ready` WS pushes) and, later, the SW offline prefetch.
// Drives the ambient filament + the Sync sheet + every "audio not ready" surface,
// through the Narration service (sync/sync.service.ts).

import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import { useStore } from "@/_store/use-store.ts";
import { contentFetch } from "@/native-sync";
import { keepUnchanged } from "@/sync/keep-unchanged.ts";
import {
  NOTHING_SYNCING,
  rollUp,
  type RollupRow,
  type SyncStatus,
} from "@/sync/narration.domain.ts";

const state = memoryStore(NOTHING_SYNCING);
export const syncStatus: ReadableStore<SyncStatus> = state;

/** A chapter whose audio just became ready (a WS `chapter-ready` push). The
 *  audio engine listens so a tap that was "generating…" auto-plays on arrival. */
export interface ChapterReady {
  book: string;
  rendition: string;
  lang: string;
  path: string;
}
const readySubs = new Set<(e: ChapterReady) => void>();

/** Subscribe to chapter-ready events; returns an unsubscribe. */
export function onChapterReady(cb: (e: ChapterReady) => void): () => void {
  readySubs.add(cb);
  return () => {
    readySubs.delete(cb);
  };
}

/** Dispatch a chapter-ready (called by the WS handler) + refresh the rollup. */
export function dispatchChapterReady(e: ChapterReady): void {
  for (const s of readySubs) s(e);
  void refreshSyncStatus();
}

/** Re-fetch `/api/tasks` and publish. Called on app start, on a `chapter-ready`
 *  push, and periodically while anything is pending. */
export async function refreshSyncStatus(): Promise<void> {
  try {
    // fresh: live audio-gen status online, last-known offline (don't fail the
    // Sync sheet / ambient indicator on a dropped network).
    const res = await contentFetch("/api/tasks", { fresh: true });
    if (!res.ok) return;
    const rows = (await res.json()) as RollupRow[];
    // Polls and pushes mostly repeat what is known; keep that quiet.
    state.set((prev) => keepUnchanged(prev, { ...prev, ...rollUp(rows) }));
  } catch {
    // offline / transient — keep the last view.
  }
}

const POLL_MS = 5000;

/** Refresh repeatedly until the returned function is called. Nobody sees the
 *  progress while the app is backgrounded (e.g. listening with the screen
 *  locked); it catches up the moment it is visible again. */
export function pollSyncStatus(): () => void {
  const timer = window.setInterval(() => {
    if (document.visibilityState !== "hidden") void refreshSyncStatus();
  }, POLL_MS);
  const onVisible = (): void => {
    if (document.visibilityState === "visible") void refreshSyncStatus();
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/** For components that are not split into Connector and View yet; a Connector
 *  reads the atoms in `sync/sync.model.ts`. */
export function useSyncStatus(): SyncStatus {
  return useStore(syncStatus);
}
