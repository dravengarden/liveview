import { applyCachedChanges, rewriteTotals } from "./agg.ts";
import { audioInUse } from "./audio-in-use.ts";
import { dropBodies } from "./drop-bodies.ts";
import { idbRequest, withTxn } from "./idb.ts";
import { adoptPathIndex, indexedRoot, pathRecordForHash } from "./path-index.ts";
import {
  readPaths,
  readRoot,
  readRootFrom,
  sameRecord,
  steps,
  UNDER_WAY,
  writeRoot,
  writeStep,
} from "./path-store.ts";
import { currentReplicaPolicy } from "./policy.ts";
import {
  type BlobRecord,
  type BodyVersion,
  type Manifest,
  MANIFEST_PROTOCOL_VERSION,
  META_PROTOCOL_VERSION,
  type MetaRecord,
  type PathRecord,
  protocolError,
  protocolTooNew,
  type Resource,
  STORE_AGG,
  STORE_BLOBS,
  STORE_META,
  isAudioKind,
} from "./schema.domain.ts";
import { storedHashes } from "./stored-hashes.ts";
import { awaitsBodies, groupPaths, neverServed, type PathChange, planUpdate } from "./update.domain.ts";
import { withWorklistLock } from "./worklist.ts";

export {
  allPathRecords,
  normalizeReplicaUrl,
  onPathIndexAdopted,
  onPathsUpdated,
  pathRecordByUrl,
  pathRecordForHash,
  resetPathIndex,
} from "./path-index.ts";

export function rejectNewerProtocol(version: number): void {
  if (protocolTooNew(version)) throw protocolError(version);
}

export function parseRoot(json: string): { protocol_version: number; root: string } {
  const raw: unknown = JSON.parse(json);
  if (!raw || typeof raw !== "object") throw new Error("root parse: not an object");
  const rec = raw as Record<string, unknown>;
  const protocol_version = typeof rec["protocol_version"] === "number"
    ? rec["protocol_version"]
    : MANIFEST_PROTOCOL_VERSION;
  rejectNewerProtocol(protocol_version);
  if (typeof rec["root"] !== "string") throw new Error("root parse: missing root");
  return { protocol_version, root: rec["root"] };
}

function address(value: unknown): Pick<Resource, "hash" | "url" | "bytes"> {
  if (value && typeof value === "object" && "hash" in value && typeof value.hash === "string" &&
    "url" in value && typeof value.url === "string" && "bytes" in value && typeof value.bytes === "number") {
    return { hash: value.hash, bytes: value.bytes, url: value.url };
  }
  throw new Error("Invalid chapter address");
}

function recordingResources(value: unknown, path: string, resources: Resource[]) {
  if (!value || typeof value !== "object" || !("sound" in value) || !("bundle" in value) ||
    !("duration_ms" in value) || typeof value.duration_ms !== "number" || value.duration_ms <= 0) {
    throw new Error("Invalid recording");
  }
  const media = (data: unknown, mime: string) => {
    const file = address(data);
    if (file.url !== `/api/blob/${file.hash}` || !data || typeof data !== "object" ||
      !("mime" in data) || data.mime !== mime) throw new Error("Invalid recording file");
    return { ...file, mime };
  };
  const sound = media(value.sound, "audio/x-caf");
  const bundle = media(value.bundle, "application/vnd.narrakit.bundle+json");
  resources.push({ ...sound, path: `${path}#audio@recording`, kind: "audio" },
    { ...bundle, path: `${path}#marks@recording`, kind: "bundle" });
  return { sound: sound.hash, bundle: bundle.hash, bytes: sound.bytes, durationMs: value.duration_ms };
}

export function parseManifest(json: string): Manifest {
  const raw: unknown = JSON.parse(json);
  if (!raw || typeof raw !== "object") {
    throw new Error("manifest parse: not an object");
  }
  const rec = raw as Record<string, unknown>;
  const protocol_version = typeof rec["protocol_version"] === "number"
    ? rec["protocol_version"]
    : MANIFEST_PROTOCOL_VERSION;
  rejectNewerProtocol(protocol_version);
  if (typeof rec["root"] !== "string") {
    throw new Error("manifest parse: missing root");
  }
  const resourcesIn = rec["resources"];
  if (!Array.isArray(resourcesIn)) {
    throw new Error("manifest parse: missing resources");
  }
  const resources: Resource[] = [];
  const dependencies = new Set<string>();
  for (const item of resourcesIn) {
    // An entry that cannot be read would look like a resource the server
    // dropped, so nothing of such a manifest is applied.
    if (!item || typeof item !== "object") throw new Error("manifest parse: bad resource");
    const r = item as Record<string, unknown>;
    if (
      typeof r["path"] !== "string" ||
      typeof r["hash"] !== "string" ||
      typeof r["kind"] !== "string" ||
      typeof r["url"] !== "string"
    ) {
      throw new Error("manifest parse: bad resource");
    }
    const bytes = typeof r["bytes"] === "number" ? r["bytes"] : 0;
    if (r["kind"] === "text" && r["v"] === 2) {
      const path = r["path"];
      const legacy = address(r["legacy"]);
      if (!legacy.url.startsWith("/api/file?") || !Array.isArray(r["resources"])) throw new Error("Invalid chapter");
      resources.push({ path, kind: "text", ...legacy });
      const hashes: string[] = [];
      for (const file of r["resources"]) {
        const asset = address(file);
        if (asset.url !== `/api/blob/${asset.hash}`) throw new Error("Invalid chapter file");
        hashes.push(asset.hash);
        if (dependencies.has(asset.hash)) continue;
        dependencies.add(asset.hash);
        const picture = file && typeof file.name === "string" && file.name.startsWith("image:");
        resources.push({ ...asset, path: `@document/${asset.hash}`, kind: picture ? "asset" : "dependency" });
      }
      const page = address(item);
      if (page.url !== `/api/blob/${page.hash}?body=2`) throw new Error("Invalid chapter URL");
      const recording = r["recording"] === undefined ? undefined : recordingResources(r["recording"], path, resources);
      resources.push({ ...page, path: `${path}#document`, kind: "document", dependencies: hashes,
        ...(recording ? { recording } : {}) });
      continue;
    }
    resources.push({
      ...(typeof r["mime"] === "string" ? { mime: r["mime"] } : {}),
      path: r["path"],
      hash: r["hash"],
      kind: r["kind"],
      bytes,
      url: r["url"],
    });
  }
  return { protocol_version, root: rec["root"], resources };
}

/** A server that lost its catalog answers with an empty library. Taking that
 *  for "every book was removed" would empty every device that asks. */
function namesNoContent(manifest: Manifest): boolean {
  return manifest.resources.every((resource) => resource.kind === "list");
}

/** Where a record stands in the order of an update. Whatever prefix of it is
 *  written, a reader of any version finds each chapter whole, and what adopts
 *  updates finds nothing it could drop too early: images are listed before the
 *  chapters that wait for them, and a chapter that left its book is marked
 *  together with the lists that no longer name it. */
function rank({ record }: PathChange): number {
  if (!record) return 4;
  if (record.unlisted) return record.kind === "text" ? TOGETHER : 3;
  if (record.kind === "list") return TOGETHER;
  return groupPaths(record).length > 1 ? 1 : 0;
}
const TOGETHER = 2;

/** The transactions of an update, in their order. */
function plannedSteps(
  previous: ReadonlyMap<string, PathRecord>,
  records: ReadonlyMap<string, PathRecord>,
): readonly (readonly PathChange[])[] {
  const ranks: PathChange[][] = [[], [], [], [], []];
  const change = (path: string, record: PathRecord | undefined): void => {
    ranks[rank({ path, record })]?.push({ path, record });
  };
  const listed = new Set<string>();
  for (const { path, kind } of records.values()) {
    for (const member of groupPaths({ path, kind })) {
      const record = records.get(member);
      if (!record || listed.has(member)) continue;
      listed.add(member);
      if (!sameRecord(previous.get(member), record)) change(member, record);
    }
  }
  for (const path of previous.keys()) if (!records.has(path)) change(path, undefined);
  return ranks.flatMap((changes, at) =>
    at === TOGETHER ? changes.length > 0 ? [changes] : [] : steps(changes));
}

/** Rows per transaction. A chapter read waits for the one that is running. */
const ROWS = 60;

/** Give audio its row, which records that its file is here, and correct what the
 *  server says otherwise of a stored body. Other bodies bring their own row. */
async function writeRows(
  previous: ReadonlyMap<string, PathRecord>,
  resources: ReadonlyMap<string, Resource>,
  rows: ReadonlySet<string>,
): Promise<void> {
  const known = new Map<string, BodyVersion>();
  for (const rec of previous.values()) {
    known.set(rec.hash, rec);
    if (rec.next) known.set(rec.next.hash, rec.next);
  }
  const added: Resource[] = [];
  const corrected: Resource[] = [];
  for (const resource of resources.values()) {
    if (!rows.has(resource.hash)) {
      if (isAudioKind(resource.kind)) added.push(resource);
      continue;
    }
    const old = known.get(resource.hash);
    if (old && (old.kind !== resource.kind || old.bytes !== resource.bytes)) corrected.push(resource);
  }
  const mtime = Date.now();
  for (let from = 0; from < added.length; from += ROWS) {
    await withTxn([STORE_BLOBS], "readwrite", async (txn) => {
      const blobs = txn.objectStore(STORE_BLOBS);
      const step = added.slice(from, from + ROWS);
      // Another tab may have stored the file meanwhile.
      const keys = await Promise.all(step.map(({ hash }) => idbRequest(blobs.getKey(hash))));
      step.forEach(({ hash, kind, bytes }, at) => {
        if (keys[at] !== undefined) return;
        void blobs.put({ hash, kind, bytes, pinned: 0, mtime, present: 0 } satisfies BlobRecord);
      });
    });
  }
  for (let from = 0; from < corrected.length; from += ROWS) {
    await withTxn([STORE_BLOBS, STORE_AGG], "readwrite", async (txn) => {
      const blobs = txn.objectStore(STORE_BLOBS);
      const changes = await Promise.all(corrected.slice(from, from + ROWS).map(async ({ hash, kind, bytes }) => {
        const old = await idbRequest(blobs.get(hash) as IDBRequest<BlobRecord | undefined>);
        const next = old && { ...old, kind, bytes };
        if (next) void blobs.put(next);
        return [old, next] as const;
      }));
      await applyCachedChanges(txn, changes);
    });
  }
}

/** One attempt. False when another tab changed the library under it. */
async function applyOnce(manifest: Manifest, resources: readonly Resource[]): Promise<boolean> {
  const { records: previous, root } = await readPaths();
  if (previous.size > 0 && namesNoContent(manifest)) {
    throw new Error("manifest names no content; the stored library stands");
  }
  const { rows, present } = await storedHashes();
  const byHash = new Map<string, Resource>();
  for (const resource of resources) if (!byHash.has(resource.hash)) byHash.set(resource.hash, resource);
  const records = planUpdate(previous, resources, (hash) => present.has(hash), {
    complete: currentReplicaPolicy().mode === "eager",
    // Adoption reads what the chapters name, and takes over the rest.
    images: () => undefined,
    givenUp: () => false,
    inUse: audioInUse(),
  });

  await writeRows(previous, byHash, rows);
  let expected = root;
  for (const step of plannedSteps(previous, records)) {
    const begin = expected === UNDER_WAY
      ? undefined
      : (meta: IDBObjectStore): Promise<void> => writeRoot(meta, UNDER_WAY, true);
    if (!await writeStep(step, previous, expected, begin)) return false;
    expected = UNDER_WAY;
  }
  const finished = await withTxn([STORE_META, STORE_AGG], "readwrite", async (txn) => {
    const meta = txn.objectStore(STORE_META);
    if (await readRootFrom(meta) !== expected) return false;
    await rewriteTotals(txn, resources);
    await writeRoot(meta, manifest.root, awaitsBodies(records.values()));
    await idbRequest(
      meta.put({ key: META_PROTOCOL_VERSION, value: manifest.protocol_version } satisfies MetaRecord),
    );
    return true;
  });
  if (!finished) return false;

  // From here on reads go by the new records, so what only the old ones named
  // can go.
  adoptPathIndex(records.values(), manifest.root);
  await dropBodies([...rows].filter((hash) => !pathRecordForHash(hash)), manifest.root);
  return true;
}

/** Tabs that open together apply the same manifest and agree at once. */
const ATTEMPTS = 4;

/**
 * Take over what the server publishes. Nothing that is stored and still useful
 * goes: a path keeps its stored version until the new one is stored
 * (`planUpdate`), and only bodies that no path names any more are deleted.
 *
 * The plan is made from keys and path records outside of any write, and written
 * in short transactions, so that a chapter read never waits for the update. The
 * library is whole between any two of them; until the last one the root says
 * that an update is under way.
 */
export async function applyDag(manifest: Manifest): Promise<void> {
  rejectNewerProtocol(manifest.protocol_version);
  const resources = manifest.resources.filter((resource) => !neverServed(resource));
  await withWorklistLock(async () => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      if (await applyOnce(manifest, resources)) return;
    }
    throw new Error("another tab keeps changing the library");
  });
}

export async function hydratePathIndex(): Promise<void> {
  const { records, root } = await readPaths();
  adoptPathIndex(records.values(), root);
}

let rereading: Promise<boolean> | undefined;

/** Read the index again when another tab applied a manifest since. Whether it
 *  did; shared, because every image of a chapter may ask at once. */
export function rereadStaleIndex(): Promise<boolean> {
  rereading ??= (async () => {
    // While an update is written nothing is deleted, so what this tab knows holds.
    const isStale = (root: string | null): boolean => root !== UNDER_WAY && root !== indexedRoot();
    if (!isStale(await readRoot())) return false;
    // Not while a manifest is being applied here: its index is the newer one.
    return await withWorklistLock(async () => {
      if (isStale(await readRoot())) await hydratePathIndex();
      return true;
    });
  })().finally(() => {
    rereading = undefined;
  });
  return rereading;
}
