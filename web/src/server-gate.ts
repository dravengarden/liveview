// When this device asks the server at all. A server that fails again and again
// is left alone: one request at a time finds out whether it is back.

import { noteServerUnreachable, SIGN_IN_HEADER } from "./serverReachability.ts";

export const GATE_FAILURES = 5;
export const PROBE_FIRST_MS = 30_000;
export const PROBE_MAX_MS = 15 * 60_000;
/** A probe that never reports back must not keep the gate shut. */
const PROBE_LOST_MS = 60_000;
/** Longer than any honest `Retry-After`; a wrong clock must not cost days. */
const RETRY_AFTER_MAX_MS = 24 * 60 * 60_000;

export interface ServerGate {
  /** Whether a request may go out now. While the server rests, at most one may:
   *  the probe, and a `true` is that probe's permission. */
  admit(now: number): boolean;
  /** Whether requests are held back; asking takes no permission. */
  resting(now: number): boolean;
  /** When the next request may go out. */
  nextAt(now: number): number;
  failed(now: number, retryAfterMs?: number): void;
  answered(): void;
  /** The probe was called off before it told anything: another may go out. */
  released(): void;
  /** Something suggests that asking is worth it (a reader waits, the network
   *  came back): the next request may be the probe. Never overrides a
   *  `Retry-After`. */
  expectAnswer(now: number): void;
}

export function createServerGate(): ServerGate {
  let failures = 0;
  /** The wait before the next probe; undefined while the server is in use. */
  let wait: number | undefined;
  let probeAt = 0;
  let probeSentAt: number | undefined;
  /** The server named this time itself. */
  let askedUntil = 0;
  const resting = (now: number): boolean => wait !== undefined || now < askedUntil;
  const probing = (now: number): boolean =>
    probeSentAt !== undefined && now - probeSentAt < PROBE_LOST_MS;
  return {
    resting,
    nextAt: (now) =>
      resting(now)
        ? Math.max(now, probeAt, askedUntil, probing(now) ? (probeSentAt ?? 0) + PROBE_LOST_MS : 0)
        : now,
    admit(now) {
      if (!resting(now)) return true;
      if (now < probeAt || now < askedUntil || probing(now)) return false;
      probeSentAt = now;
      return true;
    },
    failed(now, retryAfterMs) {
      if (retryAfterMs !== undefined) {
        askedUntil = Math.max(askedUntil, now + Math.min(retryAfterMs, RETRY_AFTER_MAX_MS));
      }
      if (wait === undefined) {
        failures += 1;
        if (failures < GATE_FAILURES) return;
        wait = PROBE_FIRST_MS;
      } else if (probeSentAt === undefined) {
        // A request from before the rest: it says nothing new.
        return;
      } else {
        wait = Math.min(wait * 2, PROBE_MAX_MS);
      }
      probeSentAt = undefined;
      probeAt = now + wait;
    },
    answered() {
      failures = 0;
      wait = undefined;
      probeAt = 0;
      probeSentAt = undefined;
      askedUntil = 0;
    },
    released() {
      probeSentAt = undefined;
    },
    expectAnswer(now) {
      if (wait !== undefined) probeAt = Math.min(probeAt, now);
    },
  };
}

/** `Retry-After` in ms from now; undefined without a usable one. */
export function retryAfterMs(headers: Headers, now: number): number | undefined {
  const value = headers.get("retry-after")?.trim();
  if (!value) return undefined;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** Whether an answer means that the server cannot serve now. A refusal for want
 *  of a session comes from a server that is well. */
export function isServerFailure(response: Pick<Response, "status" | "headers">): boolean {
  if (response.headers.get(SIGN_IN_HEADER) === "required") return false;
  return response.status >= 500 || response.status === 429;
}

export function noteAnswer(
  gate: ServerGate,
  response: Pick<Response, "status" | "headers">,
  now: number,
): void {
  if (isServerFailure(response)) gate.failed(now, retryAfterMs(response.headers, now));
  else gate.answered();
}

/** The gate of the page. */
export const serverGate = createServerGate();

/** The request was not sent: the server rests. */
export class ServerResting extends Error {
  override readonly name = "ServerResting";
}

/** The app's own API. The version probe picks the route to the server and has
 *  its own pace; the telemetry sink is not the library server. */
function isGated(url: string): boolean {
  const base = globalThis.location?.origin;
  const { pathname } = new URL(url, base?.startsWith("http") ? base : "http://localhost");
  return pathname.startsWith("/api/") && pathname !== "/api/version" && pathname !== "/api/ingest";
}

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** `fetch` that respects the gate and teaches it. What the reader did just now
 *  (every write) is worth a probe. */
export function gatedFetch(inner: Fetch, gate: ServerGate, clock: () => number): Fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    if (!isGated(request?.url ?? String(input))) return await inner(input, init);
    const method = init?.method ?? request?.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") gate.expectAnswer(clock());
    const probe = gate.resting(clock());
    if (!gate.admit(clock())) {
      noteServerUnreachable();
      throw new ServerResting("the server is left alone for now");
    }
    try {
      const response = await inner(input, init);
      noteAnswer(gate, response, clock());
      return response;
    } catch (error) {
      // The caller lost interest; that says nothing about the server.
      const { signal } = init ?? {};
      const cancelled = signal?.aborted === true &&
        (signal.reason as { name?: unknown } | undefined)?.name === "AbortError";
      if (!cancelled) gate.failed(clock());
      else if (probe) gate.released();
      throw error;
    }
  };
}

/** Gate every API request of the page. Install it over the session fetch and
 *  under everything that rewrites URLs. */
export function installServerGate(): void {
  const scope = globalThis as { fetch: Fetch; __lvServerGate?: boolean };
  if (scope.__lvServerGate) return;
  scope.__lvServerGate = true;
  scope.fetch = gatedFetch(scope.fetch.bind(globalThis), serverGate, Date.now);
  globalThis.addEventListener("online", () => serverGate.expectAnswer(Date.now()));
}
