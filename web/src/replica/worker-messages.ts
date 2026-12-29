// What the page and its download worker say to each other.

import type { FailureKind } from "../retry-limits.ts";
import type { sessionToken } from "../session-token.ts";
import type { FillStep, ReplicaWorkerFillItem } from "./packs.domain.ts";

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

export interface ReplicaWorkerFill {
  type: "fill";
  steps: readonly FillStep[];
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
  /** What came of asking for a pack; its items are reported one by one. */
  | { type: "pack"; pack: string; failure?: FailureKind; retryAfterMs?: number }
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
