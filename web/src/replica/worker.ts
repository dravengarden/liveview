import { sessionHeaders, sessionToken, setSessionToken } from "../session-token.ts";
import { MAIN_THREAD_BUDGET_MS, TEXT_ART_CONCURRENCY } from "./schema.domain.ts";

export interface ReplicaWorkerInit {
  type: "init";
  remoteBase: string;
  origins: string[];
}

/** The worker's copy of the app's session (session-token.ts). */
export interface ReplicaWorkerSession {
  type: "session";
  session: ReturnType<typeof sessionToken>;
}

export interface ReplicaWorkerFillItem {
  hash: string;
  url: string;
  kind: string;
  bytes: number;
}

export interface ReplicaWorkerFill {
  type: "fill";
  items: ReplicaWorkerFillItem[];
  /** Main thread's current full-size artwork policy; the worker's module copy
   *  otherwise diverges after a quota-driven flip on either side. */
  persistFullSizeArtwork?: boolean;
}

export type ReplicaWorkerIn = ReplicaWorkerInit | ReplicaWorkerFill | ReplicaWorkerSession;

/** Workers never see installApiShim(); every fetch URL must already be absolute. */
export function joinRemoteUrl(remoteBase: string, pathOrUrl: string): string {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(pathOrUrl)) return pathOrUrl;
  const base = remoteBase.endsWith("/") ? remoteBase.slice(0, -1) : remoteBase;
  const path = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
  return `${base}${path}`;
}

export function replicaWorkerInitMessage(
  remoteBase: string,
  origins: readonly string[],
): ReplicaWorkerInit {
  return { type: "init", remoteBase, origins: [...origins] };
}

export function replicaWorkerSessionMessage(): ReplicaWorkerSession {
  return { type: "session", session: sessionToken() };
}

export async function runWithTimeBudget<T>(
  items: readonly T[],
  each: (item: T) => Promise<void>,
  budgetMs: number = MAIN_THREAD_BUDGET_MS,
): Promise<void> {
  let i = 0;
  while (i < items.length) {
    const start = performance.now();
    while (i < items.length && performance.now() - start < budgetMs) {
      const item = items[i];
      if (item === undefined) break;
      i += 1;
      await each(item);
    }
    if (i < items.length) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    }
  }
}

export function spawnReplicaWorker(init: {
  remoteBase: string;
  origins: readonly string[];
}): Worker | null {
  // Dedicated workers need a window document; unit tests have Worker but no UI.
  if (typeof Worker === "undefined" || typeof document === "undefined") {
    return null;
  }
  try {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
      name: "lv-replica",
    });
    worker.postMessage(replicaWorkerInitMessage(init.remoteBase, init.origins));
    if (sessionToken()) worker.postMessage(replicaWorkerSessionMessage());
    return worker;
  } catch {
    return null;
  }
}

function inDedicatedWorker(): boolean {
  const scope = globalThis as {
    DedicatedWorkerGlobalScope?: { prototype?: object };
    importScripts?: unknown;
    document?: unknown;
  };
  return typeof scope.DedicatedWorkerGlobalScope === "function" &&
    typeof scope.importScripts === "function" &&
    scope.document === undefined;
}

let workerRemoteBase = "";

async function poolMap<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let i = 0;
  const n = Math.min(Math.max(limit, 1), items.length);
  if (n === 0) return;
  const runners = Array.from({ length: n }, async () => {
    while (i < items.length) {
      const item = items[i];
      i += 1;
      if (item === undefined) continue;
      await fn(item);
    }
  });
  await Promise.all(runners);
}

let policyBridged = false;

async function workerFill(
  items: ReplicaWorkerFillItem[],
  persistFullSizeArtwork: boolean | undefined,
): Promise<void> {
  const { hasBlob, putBlob } = await import("./blobs.ts");
  const { isAudioKind } = await import("./schema.domain.ts");
  const {
    onPersistFullSizeArtworkChange,
    persistBodyForKind,
    setPersistFullSizeArtwork,
  } = await import("./policy.ts");
  if (persistFullSizeArtwork !== undefined) {
    setPersistFullSizeArtwork(persistFullSizeArtwork);
  }
  if (!policyBridged) {
    policyBridged = true;
    // Registered after the sync above so echoing the main thread's own value
    // back is avoided; only a worker-side quota flip is reported.
    onPersistFullSizeArtworkChange((on) => {
      self.postMessage({ type: "policy", persistFullSizeArtwork: on });
    });
  }
  const textArt: ReplicaWorkerFillItem[] = [];
  for (const item of items) {
    const url = joinRemoteUrl(workerRemoteBase, item.url);
    if (isAudioKind(item.kind)) {
      self.postMessage({
        type: "media",
        hash: item.hash,
        url,
        bytes: item.bytes,
      });
      continue;
    }
    textArt.push(item);
  }
  let fallback: ReplicaWorkerFillItem[] | null = null;
  await poolMap(textArt, TEXT_ART_CONCURRENCY, async (item) => {
    if (fallback) return;
    const url = joinRemoteUrl(workerRemoteBase, item.url);
    try {
      if (!persistBodyForKind(item.kind)) {
        // Policy flipped (quota) since the main thread built this batch.
        self.postMessage({ type: "skipped", hash: item.hash });
        return;
      }
      if (await hasBlob(item.hash)) {
        self.postMessage({ type: "filled", hash: item.hash });
        return;
      }
      const headers = sessionHeaders(url);
      const response = await fetch(url, { cache: "no-store", ...(headers ? { headers } : {}) });
      if (!response.ok) {
        self.postMessage({
          type: "error",
          hash: item.hash,
          message: `fetch ${response.status}`,
        });
        return;
      }
      const buffer = await response.arrayBuffer();
      await putBlob({
        hash: item.hash,
        kind: item.kind,
        bytes: item.bytes || buffer.byteLength,
        pinned: 0,
        mtime: Date.now(),
        present: 1,
        data: buffer,
      });
      self.postMessage({ type: "filled", hash: item.hash });
    } catch (error) {
      const message = error instanceof Error ? error.message : "fill failed";
      if (
        error instanceof Error &&
        (error.name === "InvalidStateError" || /indexeddb/i.test(message))
      ) {
        fallback = items;
        return;
      }
      self.postMessage({ type: "error", hash: item.hash, message });
    }
  });
  if (fallback) {
    self.postMessage({
      type: "fallback",
      reason: "indexeddb",
      items: fallback,
    });
  }
}

if (inDedicatedWorker()) {
  self.addEventListener("message", (event: MessageEvent<ReplicaWorkerIn>) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "init") {
      workerRemoteBase = msg.remoteBase;
      self.postMessage({ type: "ready", remoteBase: workerRemoteBase });
      return;
    }
    if (msg.type === "session") {
      setSessionToken(msg.session?.token ?? null, msg.session?.origin ?? null);
      return;
    }
    if (msg.type === "fill") {
      void workerFill(msg.items, msg.persistFullSizeArtwork).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "worker fill";
        self.postMessage({
          type: "fallback",
          reason: message,
          items: msg.items,
        });
      });
    }
  });
}
