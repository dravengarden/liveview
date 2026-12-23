import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import { BUNDLED, REMOTE } from "@/apiBase.ts";
import { keepUnchanged } from "@/sync/keep-unchanged.ts";
import type { NarrationQueueStatus } from "./settings.domain.ts";

const FIRST_READ_MS = 1_000;
const RESUME_READ_MS = 500;
const POLL_MS = 10_000;
const READ_TIMEOUT_MS = 10_000;
const WRITE_TIMEOUT_MS = 15_000;

const endpoint = (): string => `${BUNDLED ? REMOTE : ""}/api/speech-preparation`;

/** The constant-size summary the server keeps; chapters are never enumerated
 *  in the reader. */
export function createNarrationQueue(): {
  readonly status: ReadableStore<NarrationQueueStatus | null>;
  readonly watch: () => () => void;
  readonly setPaused: (paused: boolean) => Promise<void>;
} {
  const status = memoryStore<NarrationQueueStatus | null>(null);

  /** Poll while the page is visible, one request at a time. */
  function watch(): () => void {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    // Invalidates a response that was requested before the page was hidden.
    let epoch = 0;
    const refresh = async (): Promise<void> => {
      if (stopped || document.hidden) return;
      const requestEpoch = ++epoch;
      const request = new AbortController();
      controller = request;
      const timeout = setTimeout(() => request.abort(), READ_TIMEOUT_MS);
      try {
        const response = await fetch(endpoint(), { signal: request.signal });
        if (response.ok) {
          const next = await response.json() as NarrationQueueStatus;
          if (!stopped && requestEpoch === epoch) {
            status.set((prev) => keepUnchanged(prev, next));
          }
        }
      } catch {
        // Keep the last summary during a connection interruption.
      } finally {
        clearTimeout(timeout);
        if (!stopped && requestEpoch === epoch && !document.hidden) schedule(POLL_MS);
      }
    };
    const schedule = (ms: number): void => {
      timer = setTimeout(() => void refresh(), ms);
    };
    const onVisibility = (): void => {
      ++epoch;
      clearTimeout(timer);
      controller?.abort();
      if (!document.hidden) schedule(RESUME_READ_MS);
    };
    schedule(FIRST_READ_MS);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }

  async function setPaused(paused: boolean): Promise<void> {
    const response = await fetch(endpoint(), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paused }),
      signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(await response.text());
    status.set(await response.json() as NarrationQueueStatus);
  }

  return { status, watch, setPaused };
}
