import { sessionHeaders, sessionToken, setSessionToken } from "../session-token.ts";
import type { FailureKind } from "../retry-limits.ts";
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

/** What the worker reports about a batch. Every posted item is answered by
 *  exactly one of `filled`, `failed`, `full` and `skipped`, or the whole batch by
 *  `fallback`. */
export type ReplicaWorkerOut =
  | { type: "ready"; remoteBase: string }
  | { type: "media"; hash: string; url: string; bytes: number }
  | { type: "filled"; hash: string }
  | { type: "failed"; hash: string; failure: FailureKind; retryAfterMs?: number }
  /** The device has no room for this body. */
  | { type: "full"; hash: string; kind: string }
  /** Not tried, because of what happened to earlier items. */
  | { type: "skipped"; hash: string; signIn?: true }
  | { type: "fallback"; reason: string; items: ReplicaWorkerFillItem[] };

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

const report = (message: ReplicaWorkerOut): void => self.postMessage(message);

/** Fetch and store one batch. It ends early when going on is pointless: the
 *  server fails again and again, wants a sign-in, or the device is full. */
async function workerFill(
  items: ReplicaWorkerFillItem[],
  persistFullSizeArtwork: boolean | undefined,
): Promise<void> {
  const { blobWriter, hasBlob } = await import("./blobs.ts");
  const { isQuotaExceeded } = await import("./idb.ts");
  const { fetchBody } = await import("./fetch-body.ts");
  const { createServerGate } = await import("../server-gate.ts");
  const { isAudioKind } = await import("./schema.domain.ts");
  const { persistBodyForKind, setPersistFullSizeArtwork } = await import("./policy.ts");
  if (persistFullSizeArtwork !== undefined) {
    setPersistFullSizeArtwork(persistFullSizeArtwork);
  }
  const textArt: ReplicaWorkerFillItem[] = [];
  for (const item of items) {
    if (!isAudioKind(item.kind)) {
      textArt.push(item);
      continue;
    }
    report({
      type: "media",
      hash: item.hash,
      url: joinRemoteUrl(workerRemoteBase, item.url),
      bytes: item.bytes,
    });
  }
  const gate = createServerGate();
  const store = blobWriter();
  let stopped: "full" | "sign-in" | "fallback" | undefined;
  const failed = (hash: string, failure: FailureKind, retryAfterMs?: number): void =>
    report({ type: "failed", hash, failure, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });

  await poolMap(textArt, TEXT_ART_CONCURRENCY, async (item) => {
    if (stopped === "fallback") return;
    if (stopped || gate.resting(Date.now()) || !persistBodyForKind(item.kind)) {
      report({ type: "skipped", hash: item.hash });
      return;
    }
    try {
      if (await hasBlob(item.hash)) {
        report({ type: "filled", hash: item.hash });
        return;
      }
      const url = joinRemoteUrl(workerRemoteBase, item.url);
      const answer = await fetchBody(item, url, sessionHeaders(url));
      switch (answer.kind) {
        case "body":
          gate.answered();
          await store({
            hash: item.hash,
            kind: item.kind,
            bytes: item.bytes || answer.data.byteLength,
            pinned: 0,
            mtime: Date.now(),
            present: 1,
            data: answer.data,
          });
          report({ type: "filled", hash: item.hash });
          return;
        case "refused":
          gate.answered();
          failed(item.hash, "refused");
          return;
        case "unanswered":
          gate.failed(Date.now(), answer.retryAfterMs);
          failed(item.hash, "unanswered", answer.retryAfterMs);
          return;
        case "sign-in":
          stopped = "sign-in";
          report({ type: "skipped", hash: item.hash, signIn: true });
          return;
        case "resting":
          report({ type: "skipped", hash: item.hash });
          return;
      }
    } catch (error) {
      if (isQuotaExceeded(error)) {
        stopped = "full";
        report({ type: "full", hash: item.hash, kind: item.kind });
        return;
      }
      const message = error instanceof Error ? error.message : "fill failed";
      if (error instanceof Error && (error.name === "InvalidStateError" || /indexeddb/i.test(message))) {
        stopped = "fallback";
        return;
      }
      failed(item.hash, "unanswered");
    }
  });
  if (stopped === "fallback") report({ type: "fallback", reason: "indexeddb", items });
}

if (inDedicatedWorker()) {
  self.addEventListener("message", (event: MessageEvent<ReplicaWorkerIn>) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "init") {
      workerRemoteBase = msg.remoteBase;
      report({ type: "ready", remoteBase: workerRemoteBase });
      return;
    }
    if (msg.type === "session") {
      setSessionToken(msg.session?.token ?? null, msg.session?.origin ?? null);
      return;
    }
    if (msg.type === "fill") {
      void workerFill(msg.items, msg.persistFullSizeArtwork).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "worker fill";
        report({ type: "fallback", reason: message, items: msg.items });
      });
    }
  });
}
