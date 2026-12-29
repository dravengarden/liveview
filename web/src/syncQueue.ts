// Durable, keyed, last-write-wins OUTBOUND mutation queue for the cross-device
// state the reader writes back to the server — player settings (rate, sleep,
// resume pointer, per-book rendition/lang), reading progress (scroll) and the audio
// switch of a book. Those
// writes were raw fire-and-forget `fetch`es: OFFLINE they simply vanished, and
// nothing replayed them on reconnect, so an offline edit (or any edit made while
// the network blipped) was silently lost.
//
// This queue makes every such write:
//   1. OPTIMISTIC — the caller's local `mirroredStore` already updated the UI; the
//      queue is purely the write-back, off the interaction's critical path.
//   2. DURABLE     — kept in the replica's database and in localStorage, so it
//      survives a reload / app quit / cold launch, and the loss of either copy.
//   3. COLLAPSED   — only the FINAL value per key is kept (re-enqueuing a key
//      overwrites its slot), so a scrub that fires 50 progress writes, or toggling
//      a setting back and forth, flushes ONE request with the last value. "只需要
//      最终状态，重复状态取最后一个."
//   4. LWW on reconnect — each entry carries the edit's wall-clock `ts`; the server
//      applies it only if it's newer-or-equal to what it already has (the
//      `updated_at <= excluded.updated_at` guards in src/store/sql/queries.sql). So a stale
//      replay from a device that was offline can NOT clobber a fresher edit another
//      device made meanwhile — "恢复网后和 service 解决冲突，取最后一个." Combined
//      with the stores' remote-wins hydrate (load + the SettingUpdate WS push), all
//      devices converge on the newest edit.
//
// The server is the single conflict arbiter (one passive KV, last-newer-ts wins);
// the client never has to compare values, only deliver its final state with a
// timestamp. The server answers 204 when it has made its call, for a stored value
// and for one that lost to a newer edit. Nothing else ends an entry: a refusal, an
// error or a portal's page may come from anything between here and that call.

import { forEachCursor, idbRequest, withTxn } from "./replica/idb.ts";
import { replicaUsable } from "./replica/policy.ts";
import { type MetaRecord, STORE_META } from "./replica/schema.domain.ts";
import { createRetryLimits } from "./retry-limits.ts";
import { serverGate } from "./server-gate.ts";
import { onServerReachability, SIGN_IN_HEADER } from "./serverReachability.ts";
import { sessionState } from "./session.ts";
import { mutationDelivered } from "./signals.ts";
import { needsSignIn } from "./session.domain.ts";

/** A player setting, the position in a document, or the audio switch of a book. */
type Namespace = "setting" | "progress" | "audio";

interface Entry {
  value: string;
  /** Wall-clock ms at the edit, the LWW key. */
  ts: number;
}

const LS_KEY = "lv.syncq.v1";
/** One database row per entry, so that two tabs never write over each other. */
const ROW_PREFIX = "syncq:";
const RETRY_MS = 20_000;

/** A key the server keeps refusing must not be sent every 20 seconds. The wait
 *  belongs to the key: a newer value for it does not shorten it. */
const limits = createRetryLimits("lv.syncq.failures.v1", () => globalThis.localStorage);

// key = "<ns>:<id>" → the collapsed final state for that target. Globally unique
// across namespaces so settings + progress share one queue/loop.
const pending = new Map<string, Entry>();
/** The pass under way. One that is no longer this one has to stop. */
let flushing: symbol | undefined;
// Set when a flush is requested WHILE one is already running (e.g. the app
// enqueues session/rate during boot's first in-flight flush). The running flush
// re-drains instead of making those writes wait for the next interval tick.
let dirty = false;
let started = false;
/** Takes the flush triggers down again. */
let triggers = new AbortController();

function isEntry(value: unknown): value is Entry {
  if (typeof value !== "object" || value === null) return false;
  const { value: text, ts } = value as Partial<Record<keyof Entry, unknown>>;
  return typeof text === "string" && typeof ts === "number";
}

const sameEntry = (a: Entry | undefined, b: Entry): boolean =>
  a !== undefined && a.ts === b.ts && a.value === b.value;

/** The one order of edits, for this tab, localStorage and the database alike: the
 *  later one, and of two in the same millisecond always the same one. */
const isNewer = (a: Entry, b: Entry): boolean => a.ts > b.ts || (a.ts === b.ts && a.value > b.value);

/** Whether a copy may be written over what is stored. */
const replaces = (entry: Entry, stored: unknown): boolean => !isEntry(stored) || isNewer(entry, stored);

/** Whether a delivery settles what is stored: the entry itself, or an older one. */
const settles = (delivered: Entry, stored: unknown): boolean =>
  !isEntry(stored) || stored.ts < delivered.ts || sameEntry(stored, delivered);

/** Take a stored entry, unless a newer edit of the key is known. */
function adopt(key: string, entry: Entry): void {
  const known = pending.get(key);
  if (!known || isNewer(entry, known)) pending.set(key, { value: entry.value, ts: entry.ts });
}

/** What localStorage has. Every tab writes there, so nothing but the entry at hand
 *  may change. */
function readCopies(): Map<string, Entry> {
  const raw = localStorage.getItem(LS_KEY);
  if (!raw) return new Map();
  try {
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows)) return new Map();
    return new Map(rows.flatMap((row: unknown): [string, Entry][] =>
      Array.isArray(row) && typeof row[0] === "string" && isEntry(row[1]) ? [[row[0], row[1]]] : []
    ));
  } catch {
    // Unreadable: the database has the entries.
    return new Map();
  }
}

function changeCopies(change: (copies: Map<string, Entry>) => void): void {
  try {
    const copies = readCopies();
    change(copies);
    localStorage.setItem(LS_KEY, JSON.stringify([...copies]));
  } catch {
    // localStorage full / unavailable (private mode): the database has it.
  }
}

function storeCopies(entries: Iterable<readonly [string, Entry]>): void {
  changeCopies((copies) => {
    for (const [key, entry] of entries) if (replaces(entry, copies.get(key))) copies.set(key, entry);
  });
}

/** Database work follows its own order, so that an entry is never deleted by a
 *  write that was meant to come before it. */
let databaseWork: Promise<unknown> = Promise.resolve();
function inDatabase(work: (meta: IDBObjectStore) => Promise<void>): Promise<void> {
  const done = databaseWork.then(async () => {
    if (!replicaUsable()) return;
    await withTxn([STORE_META], "readwrite", (txn) => work(txn.objectStore(STORE_META)));
  }).catch(() => {
    // Without a database, localStorage alone keeps the queue.
  });
  databaseWork = done;
  return done;
}

async function readRow(meta: IDBObjectStore, key: string): Promise<unknown> {
  const row = await idbRequest(meta.get(ROW_PREFIX + key) as IDBRequest<MetaRecord | undefined>);
  return row?.value;
}

async function storeRow(meta: IDBObjectStore, key: string, entry: Entry): Promise<void> {
  if (!replaces(entry, await readRow(meta, key))) return;
  await idbRequest(meta.put({ key: ROW_PREFIX + key, value: entry } satisfies MetaRecord));
}

async function deleteRow(meta: IDBObjectStore, key: string, delivered: Entry): Promise<void> {
  if (settles(delivered, await readRow(meta, key))) await idbRequest(meta.delete(ROW_PREFIX + key));
}

function restore(): void {
  try {
    for (const [key, entry] of readCopies()) adopt(key, entry);
  } catch {
    // No localStorage: the database copy follows.
  }
}

/** How long the queue waits to hear what the database has. Longer than the start
 *  waits for the replica, so that an ordinary slow start is covered. */
export const DATABASE_WAIT_MS = 10_000;
let databaseWait: ReturnType<typeof setTimeout> | undefined;

function endDatabaseWait(): void {
  globalThis.clearTimeout(databaseWait);
  databaseWait = undefined;
}

/** Bring back what only the database still has, and give it what only
 *  localStorage has. Resolves before the reader sees restored settings. Without a
 *  usable replica it does nothing: it is called again when that is ready. */
export async function restoreQueueFromDatabase(): Promise<void> {
  if (!replicaUsable()) return;
  await inDatabase(async (meta) => {
    const range = IDBKeyRange.bound(ROW_PREFIX, `${ROW_PREFIX}\uffff`);
    await forEachCursor<MetaRecord>(meta, range, ({ key, value }) => {
      if (isEntry(value)) adopt(key.slice(ROW_PREFIX.length), value);
    });
    for (const [key, entry] of pending) await storeRow(meta, key, entry);
  });
  endDatabaseWait();
  if (pending.size === 0) return;
  storeCopies(pending);
  void flushSyncQueue();
}

/** Deliver one queued mutation to its server endpoint, stamped with its edit `ts`.
 *  Static dispatch by namespace (NOT a stored callback) so a restored-from-disk
 *  entry can flush even if its original call site never runs again this session. */
async function send(key: string, e: Entry): Promise<Response> {
  const sep = key.indexOf(":");
  const ns = key.slice(0, sep);
  const id = key.slice(sep + 1);
  if (ns === "progress") {
    return fetch("/api/progress", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: id, scroll: Number(e.value), ts: e.ts }),
    });
  }
  if (ns === "audio") {
    return fetch(`/api/audio/${encodeURIComponent(id)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...JSON.parse(e.value) as object, ts: e.ts }),
    });
  }
  // default: a /api/settings key
  return fetch("/api/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: id, value: e.value, ts: e.ts }),
  });
}

/** Whether asking the server now is pointless for every entry. */
function deliveryWaits(): boolean {
  const now = Date.now();
  return (typeof navigator !== "undefined" && navigator.onLine === false) ||
    needsSignIn(sessionState.get()) || serverGate.nextAt(now) > now;
}

/** Send one entry. False when the rest of the pass would fare no better. */
async function deliver(key: string, entry: Entry): Promise<boolean> {
  let response: Response;
  try {
    response = await send(key, entry);
  } catch {
    // The network's fault, not the key's.
    return false;
  }
  if (response.headers.has(SIGN_IN_HEADER)) return false;
  if (response.status !== 204 || response.redirected) {
    const refused = response.status >= 400 && response.status < 500 && response.status !== 429;
    limits.failed(key, refused ? "refused" : "unanswered", Date.now());
    return true;
  }
  limits.succeeded(key);
  // A newer edit of the key stays queued.
  if (sameEntry(pending.get(key), entry)) pending.delete(key);
  changeCopies((copies) => {
    if (settles(entry, copies.get(key))) copies.delete(key);
  });
  void inDatabase((meta) => deleteRow(meta, key, entry));
  mutationDelivered.emit(key);
  return true;
}

/** Try to drain the queue. Safe to call often (re-entrant-guarded). An entry
 *  leaves the queue only when the server says that it has dealt with it. */
export async function flushSyncQueue(): Promise<void> {
  // A concurrent call while a flush is in flight marks the queue dirty so the
  // running flush re-drains (a write enqueued mid-flush must NOT wait for the next
  // interval tick); the running flush owns the drain.
  if (flushing !== undefined) {
    dirty = true;
    return;
  }
  if (databaseWait !== undefined || pending.size === 0 || deliveryWaits()) return;
  const pass = Symbol("flush");
  flushing = pass;
  try {
    do {
      dirty = false;
      for (const [key, entry] of Array.from(pending)) {
        // Replaced meanwhile: the next pass has the newer edit.
        if (pending.get(key) !== entry || !limits.mayTry(key, Date.now())) continue;
        const goOn = !deliveryWaits() && await deliver(key, entry);
        if (flushing !== pass) return;
        if (!goOn) {
          // Another try is for the next trigger.
          dirty = false;
          break;
        }
      }
    } while (dirty && pending.size > 0);
  } finally {
    if (flushing === pass) flushing = undefined;
  }
}

/** Enqueue (or collapse onto) one keyed mutation and kick a flush. `value` is the
 *  already-encoded string the endpoint stores; `ts` defaults to now (the edit
 *  time). Re-enqueuing the same key overwrites its slot — only the last value
 *  survives, which is the whole point. */
export function enqueueMutation(
  namespace: Namespace,
  id: string,
  value: string,
  ts: number = Date.now(),
): void {
  ensureStarted();
  const key = `${namespace}:${id}`;
  // This edit is the last one, also within a millisecond or after the clock was
  // set back.
  const known = pending.get(key);
  const entry = { value, ts: known ? Math.max(ts, known.ts + 1) : ts };
  pending.set(key, entry);
  storeCopies([[key, entry]]);
  void inDatabase((meta) => storeRow(meta, key, entry));
  void flushSyncQueue();
}

/** Wire the flush triggers once: restore the persisted queue, then drain it
 *  whenever connectivity or visibility returns, plus a slow safety-net interval.
 *  Exported as `startSyncQueue` for main.tsx to call AFTER `installApiShim()` — a
 *  cold-launch flush of restored entries must use the shimmed fetch (relative
 *  `/api/*` rewritten to the remote origin), not the bundled `tauri://localhost`
 *  origin (which would 404). Live edits call it via
 *  `enqueueMutation` and so always run post-boot. */
function ensureStarted(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  restore();
  triggers = new AbortController();
  const { signal } = triggers;
  const flush = (): void => void flushSyncQueue();
  globalThis.addEventListener?.("online", flush, { signal });
  document.addEventListener?.("visibilitychange", () => {
    if (document.visibilityState === "visible") flush();
  }, { signal });
  const interval = globalThis.setInterval?.(flush, RETRY_MS);
  // The device can stay "online" through an outage of the server itself; drain
  // the moment any request reaches it again.
  const stopReachability = onServerReachability((state) => {
    if (state === "reachable") flush();
  });
  let waited = needsSignIn(sessionState.get());
  const stopSession = sessionState.subscribe(() => {
    const waits = needsSignIn(sessionState.get());
    if (waited && !waits) flush();
    waited = waits;
  });
  signal.addEventListener("abort", () => {
    globalThis.clearInterval(interval);
    stopReachability();
    stopSession();
  });
  // A queue restored from a prior session drains on boot, even before any new
  // edit, once the database has told whether it has newer ones.
  databaseWait = globalThis.setTimeout(() => {
    endDatabaseWait();
    void flushSyncQueue();
  }, DATABASE_WAIT_MS);
}

/** Whether a write for this key is still waiting for delivery. */
export function hasPendingMutation(
  namespace: Namespace,
  id: string,
): boolean {
  return pending.has(`${namespace}:${id}`);
}

/** Public start hook — call once from main.tsx AFTER installApiShim() so a cold
 *  launch drains writes left pending from a prior (offline) session. Idempotent. */
export const startSyncQueue = ensureStarted;

/** An undelivered preference is newer than a cached startup settings map. The
 * queue is restored by startSyncQueue before React mounts. */
export function pendingSettingValue(key: string): string | null {
  return pendingValue("setting", key);
}

/** The value that waits for delivery, if there is one. */
export function pendingValue(namespace: Namespace, id: string): string | null {
  return pending.get(`${namespace}:${id}`)?.value ?? null;
}

/** Test hook: close the app, and let every refused key be tried again. Nothing is
 *  sent afterwards. */
export function closeSyncQueue(): void {
  triggers.abort();
  flushing = undefined;
  dirty = false;
  endDatabaseWait();
  pending.clear();
  limits.clear();
  started = false;
}
