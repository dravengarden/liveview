import { Effect, Layer } from "effect";
import { networkClassStore, readingOfflineStore } from "@/connectivity.ts";
import { watchForegroundVersion } from "@/connectionStore.ts";
import { storedTextPaths } from "@/replica/mod.ts";
import { flushSyncQueue, waitingMutations } from "@/syncQueue.ts";
import { pollSyncStatus, refreshSyncStatus, syncStatus } from "@/syncStore.ts";
import { deviceDownloads } from "./device-downloads.ts";
import { openLiveUpdates } from "./live-updates.ts";
import { runningBuildId } from "./reader-build.ts";
import {
  Downloads,
  LiveUpdates,
  Narration,
  Reachability,
  ReaderBuild,
  SyncQueue,
  type SyncServices,
} from "./sync.service.ts";
import { watching } from "./watching.ts";

/** Every Live layer of the sync feature, merged; `main.tsx` already seeds it. */
export const SyncLive: Layer.Layer<SyncServices> = Layer.mergeAll(
  Layer.sync(Downloads, deviceDownloads),
  Layer.succeed(LiveUpdates, { open: openLiveUpdates }),
  Layer.succeed(Narration, {
    status: syncStatus,
    refresh: Effect.promise(refreshSyncStatus),
    poll: watching(pollSyncStatus),
  }),
  Layer.succeed(Reachability, {
    offline: readingOfflineStore,
    network: networkClassStore,
    storedTextPaths: Effect.promise(storedTextPaths),
  }),
  Layer.sync(ReaderBuild, () => ({
    id: runningBuildId(),
    watchForUpdates: watching(watchForegroundVersion),
  })),
  Layer.succeed(SyncQueue, {
    waiting: waitingMutations,
    flush: Effect.promise(flushSyncQueue),
  }),
);
