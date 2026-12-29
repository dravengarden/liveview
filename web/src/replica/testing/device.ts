// One device with an offline library and the server it follows.

import assert from "node:assert/strict";
import { downloadLimits } from "../../retry-limits.ts";
import { serverGate } from "../../server-gate.ts";
import { resetServerReachability } from "../../serverReachability.ts";
import { adoptStoredUpdates } from "../adopt.ts";
import { getBlobRecord, setPresent } from "../blobs.ts";
import { closeReplicaDb } from "../idb.ts";
import { resetKnownBodies } from "../known-bodies.ts";
import { setNativeAudioCacheProbe } from "../media-bridge.ts";
import {
  enableReplica,
  initReplica,
  loadPolicy,
  pullMissingTextArt,
  refreshReplicaManifest,
  replicaContentFetch,
  resetReplica,
  setPersistFullSizeArtwork,
  setReplicaOfflineProbe,
  setReplicaRemote,
} from "../mod.ts";
import { resetPathIndex } from "../path-index.ts";
import { keptReads } from "../resolve.ts";
import { forgetFullDevice } from "../storage.ts";
import { resetFillState } from "../sync.ts";
import { type LibraryServer, libraryServer, type PublishedFile } from "./library.ts";
import { installMemoryIndexedDB, type MemoryIdbHandle } from "./memory-idb.ts";

export interface Device {
  readonly server: LibraryServer;
  idb: MemoryIdbHandle;
  /** Take over what the server publishes and download what it lets through. */
  update(root: string, files: readonly PublishedFile[]): Promise<void>;
  /** As `update`, and the audio of `files` arrives as well. */
  fill(root: string, files: readonly PublishedFile[]): Promise<void>;
  storeAudio(files: readonly PublishedFile[]): Promise<void>;
  /** Close the app and start it again on the same stored data. */
  relaunch(): Promise<void>;
  close(): Promise<void>;
}

/** A failed download may be tried again at once, as if its wait were over. */
export async function download(): Promise<void> {
  downloadLimits.clear();
  serverGate.answered();
  await pullMissingTextArt();
  await adoptStoredUpdates();
}

export async function startDevice(): Promise<Device> {
  const idb = installMemoryIndexedDB();
  enableReplica();
  setPersistFullSizeArtwork(true);
  await resetReplica();
  resetServerReachability();
  downloadLimits.clear();
  serverGate.answered();
  forgetFullDevice();
  setNativeAudioCacheProbe(() => false);
  setReplicaRemote("http://library.test");
  loadPolicy("eager");
  const server = libraryServer();
  setReplicaOfflineProbe(() => server.cut);
  const uninstall = server.install();
  const device: Device = {
    server,
    idb,
    async update(root, files) {
      server.publish(root, files);
      await refreshReplicaManifest();
      await download();
    },
    async fill(root, files) {
      await device.update(root, files);
      await device.storeAudio(files);
    },
    async storeAudio(files) {
      for (const file of files) if (file.kind === "audio") await setPresent(file.hash, 1);
      await adoptStoredUpdates();
    },
    async relaunch() {
      await closeReplicaDb();
      resetPathIndex();
      resetKnownBodies();
      resetFillState();
      // A new run knows nothing of the server.
      resetServerReachability();
      serverGate.answered();
      await initReplica("eager");
    },
    async close() {
      // A body still being stored would hold up the next test that waits for one.
      idb.factory.answerWithheld();
      await keptReads();
      uninstall();
      resetFillState();
      setReplicaOfflineProbe(() => false);
      await closeReplicaDb();
    },
  };
  return device;
}

/** The body the reader gets, or its status when there is none. */
export async function read(url: string): Promise<string | number> {
  const response = await replicaContentFetch(url);
  return response.status === 200 ? await response.text() : response.status;
}

export async function assertOpens(files: readonly PublishedFile[]): Promise<void> {
  for (const file of files) {
    if (file.kind === "audio") {
      assert.equal((await getBlobRecord(file.hash))?.present, 1, `audio lost: ${file.path}`);
    } else {
      assert.equal(await read(file.url), file.body, `does not open: ${file.path}`);
    }
  }
}
