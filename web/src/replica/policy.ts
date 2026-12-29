import {
  CAP_GB_KEY,
  DEFAULT_CAP_GB,
  META_POLICY,
  STORE_META,
  WIFI_ONLY_KEY,
  type DataMode,
  type MetaRecord,
  type ReplicaPolicy,
} from "./schema.domain.ts";
import { memoryStore, type ReadableStore } from "../_store/store.domain.ts";
import { idbRequest, withTxn } from "./idb.ts";
import { pwaDownloadsEnabled } from "../pwa.ts";
import { audioPreloadStrategy } from "../audio/preload.ts";

let persistFullSizeArtwork = true;
let currentPolicy: ReplicaPolicy | null = null;

function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function isAppShell(): boolean {
  return "__TAURI_INTERNALS__" in globalThis;
}

export function defaultMode(): DataMode {
  return isAppShell() || pwaDownloadsEnabled() ? "eager" : "lazy";
}

export function wifiOnlyPref(): boolean {
  return (readStorage(WIFI_ONLY_KEY) ?? "0") === "1";
}

export function capBytesPref(): number {
  const gb = Number(readStorage(CAP_GB_KEY) ?? String(DEFAULT_CAP_GB)) ||
    DEFAULT_CAP_GB;
  return gb * 1_073_741_824;
}

export function loadPolicy(mode?: DataMode): ReplicaPolicy {
  currentPolicy = {
    mode: mode ?? defaultMode(),
    wifiOnly: wifiOnlyPref(),
    capBytes: capBytesPref(),
    persistFullSizeArtwork,
    audioPreload: audioPreloadStrategy(),
  };
  return currentPolicy;
}

export function currentReplicaPolicy(): ReplicaPolicy {
  return currentPolicy ?? loadPolicy();
}

export function setPersistFullSizeArtwork(on: boolean): void {
  persistFullSizeArtwork = on;
  if (currentPolicy) currentPolicy.persistFullSizeArtwork = on;
}

const inUse = memoryStore(true);

/** Whether reads go to the replica. The app starts without one that is slow to
 *  open, and uses it from the moment it is ready. */
export const replicaInUse: ReadableStore<boolean> = inUse;

/** Mark the IDB replica unusable (e.g. IndexedDB failed to open at boot).
 *  Reads then degrade to plain network fetches instead of rejecting. */
export function disableReplica(): void {
  inUse.set(false);
}

export function replicaUsable(): boolean {
  return inUse.get();
}

/** Undo {@link disableReplica}, e.g. when a slow replica is ready after all. */
export function enableReplica(): void {
  inUse.set(true);
}

export function persistBodyForKind(
  kind: string,
  policy: ReplicaPolicy = currentReplicaPolicy(),
): boolean {
  if (kind === "audio") return false;
  if (kind === "card-backdrop") return true;
  if (
    kind === "cover" || kind === "backdrop" || kind === "asset"
  ) {
    return policy.persistFullSizeArtwork;
  }
  return true;
}

export async function persistPolicy(policy: ReplicaPolicy): Promise<void> {
  currentPolicy = policy;
  persistFullSizeArtwork = policy.persistFullSizeArtwork;
  const rec: MetaRecord = { key: META_POLICY, value: policy };
  await withTxn([STORE_META], "readwrite", async (txn) => {
    await idbRequest(txn.objectStore(STORE_META).put(rec));
  });
}

export async function readPersistedPolicy(): Promise<ReplicaPolicy | null> {
  return withTxn([STORE_META], "readonly", async (txn) => {
    const rec = await idbRequest(
      txn.objectStore(STORE_META).get(META_POLICY) as IDBRequest<
        MetaRecord | undefined
      >,
    );
    if (!rec || typeof rec.value !== "object" || rec.value === null) {
      return null;
    }
    return rec.value as ReplicaPolicy;
  });
}
