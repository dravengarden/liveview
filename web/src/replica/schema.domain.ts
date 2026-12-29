/** Manifest protocol this replica can read. Missing on the wire means v1. */
export const MANIFEST_PROTOCOL_VERSION = 1;

export const REPLICA_DB = "liveview-replica";
/** 2: `by-present` index on blobs. Upgrades are additive, so an older bundle
 *  can still open a newer database (see `openReplicaDb`). */
export const REPLICA_VERSION = 2;

export const STORE_BLOBS = "blobs";
export const STORE_PATHS = "paths";
export const STORE_META = "meta";
export const STORE_AGG = "agg";
export const STORE_APM = "apm";

export const INDEX_BY_KIND = "by-kind";
export const INDEX_LRU = "lru";
export const INDEX_PRESENT = "by-present";
export const INDEX_APM_TS = "by-ts";

/** The root whose every listed body this device either stores or never had. */
export const META_ROOT = "root";
/** The root applied on top of {@link META_ROOT} while some of its bodies are
 *  still missing (see {@link PendingRoot}). */
export const META_PENDING_ROOT = "root:pending";
export const META_PROTOCOL_VERSION = "protocol_version";
export const META_POLICY = "policy";
export const META_WORKLIST = "worklist";
/** Url-keyed metadata cache (`/api/manifest`, settings, progress, …). */
export const META_URL_PREFIX = "url:";

/** Overall replica fetch budget (body included). Instant fail when net === "none". */
export const REPLICA_FETCH_MS = 15_000;
export const REPLICA_DAG_MS = 30_000;
/** Budget while the server is known unreachable: still a recovery probe, but a
 *  missing resource fails fast. */
export const REPLICA_UNREACHABLE_FETCH_MS = 4_000;
/** How long a url-keyed read with a local copy waits for a fresher server
 *  answer before serving the local copy. */
export const REPLICA_FRESH_GRACE_MS = 1_200;

/** Marks a failure of this device's storage: what was asked for may well be
 *  stored, so it is not "not downloaded". */
export const UNREADABLE_HEADER = "x-lv-unreadable";

export const AGG_ALL = "all";
export const AGG_AUDIO = "audio";
export const AGG_TEXT = "text";
export const AGG_ARTWORK = "artwork";

export const APM_MAX_ROWS = 5000;

export const WIFI_ONLY_KEY = "lv.offline.wifiOnly";
export const CAP_GB_KEY = "lv.offline.maxGB";
export const DEFAULT_CAP_GB = 20;

export const TEXT_ART_CONCURRENCY = 24;
export const MAIN_THREAD_BUDGET_MS = 16;

export type DataMode = "eager" | "lazy";
export type PresentFlag = 0 | 1;
export type PinnedFlag = 0 | 1;

export type AggKind = typeof AGG_ALL | typeof AGG_AUDIO | typeof AGG_TEXT | typeof AGG_ARTWORK;

/** One content resource — same fields as protocol v1 `Resource`. */
export interface Resource {
  readonly recording?: Recording;
  readonly mime?: string;
  readonly dependencies?: readonly string[];
  path: string;
  hash: string;
  kind: string;
  bytes: number;
  url: string;
}

export interface Manifest {
  protocol_version: number;
  root: string;
  resources: Resource[];
}

export interface BlobRecord {
  hash: string;
  kind: string;
  bytes: number;
  pinned: PinnedFlag;
  mtime: number;
  present: PresentFlag;
  data?: ArrayBuffer;
  /** Audio only: the voice it was downloaded for. */
  voice?: string;
}

/** One version of a path's body. */
export interface Recording {
  readonly durationMs: number;
  readonly sound: string;
  readonly bundle: string;
  readonly bytes: number;
}

export interface BodyVersion {
  readonly recording?: Recording;
  readonly mime?: string;
  readonly dependencies?: readonly string[];
  hash: string;
  kind: string;
  bytes: number;
  url: string;
}

/** `hash` names the version this device serves. An update that is not stored yet
 *  waits in `next`, so a reader's bundle that knows nothing of `next` still
 *  finds the stored version. */
export interface PathRecord extends BodyVersion {
  path: string;
  /** The version the server lists, until it replaces the served one. */
  next?: BodyVersion;
  /** The server lists this path no more; the device still holds its body. */
  unlisted?: 1;
  /** Audio and marks that outlived an update: the address of the transcript
   *  they were made for. Marks fit only that text. */
  madeFor?: string;
}

/** A root applied while part of the served library is older than it. `from` is
 *  the {@link META_ROOT} it was applied to: another value there means a bundle
 *  that ignores this record applied a manifest since, and this one is void. */
export interface PendingRoot {
  from: string | null;
  root: string;
}

export interface AggRecord {
  kind: string;
  cachedCount: number;
  cachedBytes: number;
  totalCount: number;
  totalBytes: number;
  pinnedBytes: number;
}

export interface ReplicaPolicy {
  mode: DataMode;
  wifiOnly: boolean;
  capBytes: number;
  persistFullSizeArtwork: boolean;
  audioPreload?: "book" | "ahead" | "off";
}

export interface Worklist {
  fetch: { hash: string; url: string }[];
  evict: string[];
}

export interface MetaRecord {
  key: string;
  value: unknown;
}

export interface ApmRecord {
  event_id: string;
  ts: number;
  body: unknown;
}

export interface ReplicaStats {
  cached: number;
  total: number;
  cachedBytes: number;
  totalBytes: number;
  audioCached: number;
  audioBytes: number;
  audioPinnedBytes: number;
}

export const ARTWORK_KINDS = new Set([
  "cover",
  "backdrop",
  "card-backdrop",
  "asset",
]);

export const TEXT_KINDS = new Set([
  "text",
  "units",
  "spoken",
  "marks",
  "json",
]);

export function isAudioKind(kind: string): boolean {
  return kind === "audio";
}

export function isArtworkKind(kind: string): boolean {
  return ARTWORK_KINDS.has(kind);
}

export function isCompactArtworkKind(kind: string): boolean {
  return kind === "card-backdrop";
}

export function aggKindOf(kind: string): Exclude<AggKind, typeof AGG_ALL> {
  if (isAudioKind(kind) || kind === "bundle") return AGG_AUDIO;
  if (isArtworkKind(kind)) return AGG_ARTWORK;
  return AGG_TEXT;
}

export function emptyAgg(kind: string): AggRecord {
  return {
    kind,
    cachedCount: 0,
    cachedBytes: 0,
    totalCount: 0,
    totalBytes: 0,
    pinnedBytes: 0,
  };
}

export function emptyWorklist(): Worklist {
  return { fetch: [], evict: [] };
}

export function protocolTooNew(version: number): boolean {
  return version > MANIFEST_PROTOCOL_VERSION;
}

export function protocolError(version: number): Error {
  return new Error(
    `manifest protocol ${version} is newer than supported ${MANIFEST_PROTOCOL_VERSION}`,
  );
}
