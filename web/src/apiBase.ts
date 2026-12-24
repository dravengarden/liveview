// Origin handling for the two ways this SPA runs:
//   • REMOTE  — served by the liveview server (PWA / browser, OR the OLD shell
//     that loaded the remote URL). Same-origin `/api/...` just works.
//   • BUNDLED — packaged INTO the native shell (frontendDist = the built SPA),
//     loaded from a LOCAL origin (tauri://localhost / capacitor-like). There is
//     no same-origin backend, so a relative `/api/...` 404s. We must point those
//     at the real server. Reader CONTENT still goes through the TypeScript IDB
//     replica (offline); this only covers the rest (audio/cover/progress/version…).
//
// Why BUNDLED at all: on a physical iOS device a REMOTE origin can't reach
// Tauri plugin IPC reliably. A LOCAL `lvsync://localhost` origin reaches the
// thin host AND keeps IndexedDB/localStorage. See memory
// tauri-remote-ipc-needs-plugin.

import { ORIGINS_LIMIT_MS, withLimit } from "./boot.ts";
import { HOST_ORIGIN } from "./native-host.ts";
import { noteServerStatus, noteServerUnreachable } from "./serverReachability.ts";

const CONFIGURED_REMOTES = (
  (import.meta as { env?: { VITE_LIVEVIEW_ORIGINS?: string } }).env
    ?.VITE_LIVEVIEW_ORIGINS ??
    "http://127.0.0.1:4160"
)
  .split(",")
  .map((origin) => origin.trim().replace(/\/$/, ""))
  .filter(Boolean);
const DEFAULT_REMOTE = CONFIGURED_REMOTES[0] ?? "http://127.0.0.1:4160";
const REMOTE_KEY = "lv.remote.origin";

/** A server-delivered SPA must not add its own build-time fallback to the
 * installed shell's deployment endpoints. Otherwise a faster unrelated local
 * service can receive settings writes while content comes from the replica. */
export function configuredRemotes(native: readonly string[], fallback: readonly string[], previous?: string | null): string[] {
  // Older shells have no origin bridge. Preserve their last working route
  // across OTA builds, while newer shells admit only their declared endpoints.
  return [...new Set(native.length > 0 ? native : [...fallback, ...(previous ? [previous] : [])])];
}

function normalizeOrigins(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate) => {
    if (typeof candidate !== "string") return [];
    const origin = candidate.trim().replace(/\/$/, "");
    try {
      const parsed = new URL(origin);
      return ["http:", "https:"].includes(parsed.protocol) &&
          parsed.origin === origin
        ? [origin]
        : [];
    } catch {
      return [];
    }
  });
}

/** Native Rust is the deployment-config authority. Web bundles are OTA-updated
 * independently and must not replace a device's working endpoints with whatever
 * defaults happened to be present in the server build. Older shells lack this
 * bridge, so compile-time origins remain a backward-compatible fallback. */
export async function nativeOrigins(limitMs = ORIGINS_LIMIT_MS): Promise<string[]> {
  try {
    // The first render waits for this answer, so it has a limit.
    return await withLimit(async (signal) => {
      const response = await fetch(`${HOST_ORIGIN}/origins`, {
        cache: "no-store",
        signal,
      });
      return response.ok ? normalizeOrigins(await response.json()) : [];
    }, limitMs, "The native host");
  } catch {
    return [];
  }
}

/** The selected liveview server. ES-module imports are live bindings, so callers
 *  see the endpoint chosen by selectRemote() before React mounts. */
export let REMOTE = DEFAULT_REMOTE;

/** True when the SPA was bundled into the native shell (local origin): running
 *  inside the Tauri shell BUT not served from the remote server. (Old shell that
 *  loaded the remote → false; PWA/browser → false; bundled-local shell → true.) */
export const BUNDLED =
  !!(globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ &&
  !["http:", "https:"].includes(globalThis.location?.protocol ?? "");

const remoteListeners = new Set<(origin: string) => void>();

/** Subscribe to a later REMOTE switch (a background re-probe found a different
 *  reachable route). Returns an unsubscribe. */
export function onRemoteChange(listener: (origin: string) => void): () => void {
  remoteListeners.add(listener);
  return () => remoteListeners.delete(listener);
}

function adoptRemote(origin: string): void {
  try {
    globalThis.localStorage?.setItem(REMOTE_KEY, origin);
  } catch {
    // Private mode / quota: use the in-memory winner for this launch.
  }
  if (origin === REMOTE) return;
  REMOTE = origin;
  for (const listener of remoteListeners) listener(origin);
}

/** The first configured backend answering `/api/version` within 750 ms, or
 *  null when every route is unavailable. */
async function probeRemotes(
  candidates: readonly string[],
): Promise<string | null> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), 750);
  try {
    return await Promise.any(
      candidates.map(async (origin) => {
        const response = await fetch(`${origin}/api/version`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`${origin} -> ${response.status}`);
        return origin;
      }),
    );
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
    controller.abort();
  }
}

/** Select a reachable configured native backend instead of treating one route
 *  as a single point of failure. When the last winner is still configured it is
 *  used at once and the probe runs in the background, switching REMOTE only if
 *  another route answers first; an offline cold launch therefore never waits on
 *  the probe. Without a usable winner (first launch, changed configuration) the
 *  bounded probe is awaited. */
export async function selectRemote(): Promise<string> {
  if (!BUNDLED) return REMOTE;
  let previous: string | null = null;
  try {
    previous = globalThis.localStorage?.getItem(REMOTE_KEY) ?? null;
  } catch {
    // Storage is an optimization only.
  }
  const configured = configuredRemotes(await nativeOrigins(), CONFIGURED_REMOTES, previous);
  const candidates = configured;
  if (previous && configured.includes(previous)) {
    REMOTE = previous;
    void probeRemotes(candidates).then((winner) => {
      if (winner) adoptRemote(winner);
    });
    return REMOTE;
  }
  const winner = await probeRemotes(candidates);
  if (winner) {
    adoptRemote(winner);
  } else {
    // Every route is unavailable: keep the prior/default origin and let the
    // replica provide the offline experience.
    REMOTE = previous && configured.includes(previous)
      ? previous
      : configured[0] ?? DEFAULT_REMOTE;
  }
  return REMOTE;
}

/** Absolutize an app URL: prepend the remote server when BUNDLED, else leave it
 *  relative (same-origin). Use for things that CAN'T go through the plugin —
 *  `<img src>` (cover/artwork) and the native audio URL. */
export function remoteUrl(path: string): string {
  if (!BUNDLED) return path;
  return path.startsWith("http") ? path : REMOTE + path;
}

/** Install a global `fetch` shim (BUNDLED only) that rewrites relative `/api/...`
 *  requests to the remote server, so every plain fetch the app makes still works.
 *  Reader CONTENT is separately served from the offline plugin via contentFetch;
 *  this is the catch-all for the rest (version/progress/settings/tasks/manifest).
 *  Idempotent. No-op on the remote origin (relative URLs already resolve). */
export function installApiShim(): void {
  if (!BUNDLED) return;
  const w = globalThis as { fetch: typeof fetch; __lvApiShim?: boolean };
  if (w.__lvApiShim) return;
  w.__lvApiShim = true;
  const orig = w.fetch.bind(globalThis);
  w.fetch = (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    let url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
    if (url.startsWith("/api/")) {
      url = REMOTE + url;
      // Offline-first safety net: cap every shimmed /api request (writes included)
      // with a timeout so an unreachable REMOTE fails FAST instead of hanging the
      // connection forever (which froze background writes/reads offline). Don't
      // clobber a caller-supplied signal; guard for older WebKit without timeout().
      const signal = init?.signal ??
        (typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(15_000)
          : null);
      return orig(url, { ...init, signal }).then(
        (response) => {
          noteServerStatus(response.status);
          return response;
        },
        (error: unknown) => {
          // A caller's own abort says nothing about the server.
          if (!init?.signal?.aborted) noteServerUnreachable();
          throw error;
        },
      );
    }
    return orig(input, init);
  };
}
