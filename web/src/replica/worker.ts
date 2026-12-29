import { sessionToken, setSessionToken } from "../session-token.ts";
import { MAIN_THREAD_BUDGET_MS } from "./schema.domain.ts";
import type {
  ReplicaWorkerIn,
  ReplicaWorkerInit,
  ReplicaWorkerOut,
  ReplicaWorkerSession,
} from "./worker-messages.ts";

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

const report = (message: ReplicaWorkerOut): void => self.postMessage(message);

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
      void import("./fill-batch.ts").then(({ fillBatch }) => fillBatch(msg, workerRemoteBase, report))
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : "worker fill";
          report({ type: "fallback", reason: message, items: msg.steps.flatMap(({ items }) => items) });
        });
    }
  });
}
