import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { FailureKind } from "../retry-limits.ts";
import { isServerFailure, retryAfterMs } from "../server-gate.ts";
import { SIGN_IN_HEADER } from "../serverReachability.ts";
import { isBodyOf } from "./body-check.ts";
import type { ReplicaWorkerFillItem } from "./packs.domain.ts";

/** What came of asking for a pack. The bodies that arrived before a failure
 *  have been handed over all the same. */
export type PackAnswer =
  | { readonly kind: "read" }
  | { readonly kind: "failed"; readonly failure: FailureKind; readonly retryAfterMs?: number }
  | { readonly kind: "sign-in" }
  /** Whoever stores the bodies wanted no more. */
  | { readonly kind: "stopped" };

/** A transfer may take as long as it needs, but not stand still. */
const STALL_MS = 60_000;
/** Bodies on their way into the database. Reading waits for them, so a pack is
 *  never held in memory as a whole. */
const PENDING = 16;

const UNANSWERED: PackAnswer = { kind: "failed", failure: "unanswered" };

/** The body of a line, if this device wants it and every byte arrived. */
function bodyOfLine(
  line: string,
  wanted: ReadonlyMap<string, ReplicaWorkerFillItem>,
): { readonly item: ReplicaWorkerFillItem; readonly data: ArrayBuffer } | undefined {
  const entry: unknown = JSON.parse(line);
  if (typeof entry !== "object" || entry === null) return undefined;
  const { hash, digest, body } = entry as Partial<Record<string, unknown>>;
  const item = typeof hash === "string" ? wanted.get(hash) : undefined;
  if (!item || typeof body !== "string") return undefined;
  const bytes = new TextEncoder().encode(body);
  if (bytesToHex(blake3(bytes)) !== digest) return undefined;
  const data = bytes.buffer.byteLength === bytes.byteLength
    ? bytes.buffer
    : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return isBodyOf(item, data) ? { item, data } : undefined;
}

/**
 * Read a pack and hand over each wanted body as soon as its line is complete.
 * `store` answers false when it wants no more. A line that is not what it says
 * is passed over; the caller asks for that body by itself.
 */
export async function readPack(
  url: string,
  wanted: ReadonlyMap<string, ReplicaWorkerFillItem>,
  store: (item: ReplicaWorkerFillItem, data: ArrayBuffer) => Promise<boolean>,
  headers: Record<string, string> = {},
): Promise<PackAnswer> {
  const abort = new AbortController();
  let stall: ReturnType<typeof setTimeout> | undefined;
  const inTime = async <T>(work: Promise<T>): Promise<T> => {
    stall = setTimeout(() => abort.abort(new DOMException("the transfer stands still", "TimeoutError")), STALL_MS);
    try {
      return await work;
    } finally {
      clearTimeout(stall);
    }
  };
  const pending = new Set<Promise<void>>();
  let stopped = false;
  const take = async (line: string): Promise<void> => {
    const found = bodyOfLine(line, wanted);
    if (!found) return;
    const stored: Promise<void> = store(found.item, found.data).then((more) => {
      stopped ||= !more;
      pending.delete(stored);
    });
    pending.add(stored);
    if (pending.size >= PENDING) await Promise.race(pending);
  };
  try {
    const response = await inTime(fetch(url, { cache: "no-store", signal: abort.signal, headers }));
    if (response.headers.get(SIGN_IN_HEADER) === "required") return { kind: "sign-in" };
    if (isServerFailure(response)) {
      const wait = retryAfterMs(response.headers, Date.now());
      return { ...UNANSWERED, ...(wait === undefined ? {} : { retryAfterMs: wait }) };
    }
    // An older server has no packs, and a portal has a page of its own.
    if (!response.ok || !response.headers.get("content-type")?.includes("ndjson") || !response.body) {
      return { kind: "failed", failure: "refused" };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let begun: string[] = [];
    for (;;) {
      const { done, value } = await inTime(reader.read());
      const parts = (done ? decoder.decode() : decoder.decode(value, { stream: true })).split("\n");
      for (const part of parts.slice(0, -1)) {
        const line = [...begun, part].join("");
        begun = [];
        if (line !== "") await take(line);
        if (stopped) {
          abort.abort();
          return { kind: "stopped" };
        }
      }
      const rest = parts.at(-1);
      if (rest) begun.push(rest);
      // The server ends every line, so one without an end was cut off.
      if (done) return begun.length > 0 ? UNANSWERED : { kind: "read" };
    }
  } catch {
    // Also a line that is no JSON: nothing after it can be trusted to be one.
    abort.abort();
    return UNANSWERED;
  } finally {
    await Promise.all(pending);
  }
}
