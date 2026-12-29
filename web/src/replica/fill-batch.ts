// Fetches and stores one batch of bodies, in the download worker.

import type { FailureKind } from "../retry-limits.ts";
import { createServerGate } from "../server-gate.ts";
import { sessionHeaders } from "../session-token.ts";
import { blobWriter, hasBlob } from "./blobs.ts";
import { fetchBody } from "./fetch-body.ts";
import { isQuotaExceeded } from "./idb.ts";
import type { FillStep, ReplicaWorkerFillItem } from "./packs.domain.ts";
import { persistBodyForKind, setPersistFullSizeArtwork } from "./policy.ts";
import { readPack } from "./read-pack.ts";
import { isAudioKind, TEXT_ART_CONCURRENCY } from "./schema.domain.ts";
import { joinRemoteUrl, type ReplicaWorkerFill, type ReplicaWorkerOut } from "./worker-messages.ts";

/** A server that refused this many packs in a row has none. */
const REFUSED_PACKS = 3;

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

/** Every item is reported exactly once. The batch ends early when going on is
 *  pointless: the server fails again and again, wants a sign-in, or the device
 *  is full. */
export async function fillBatch(
  { steps, persistFullSizeArtwork }: ReplicaWorkerFill,
  remoteBase: string,
  report: (message: ReplicaWorkerOut) => void,
): Promise<void> {
  if (persistFullSizeArtwork !== undefined) setPersistFullSizeArtwork(persistFullSizeArtwork);
  const gate = createServerGate();
  const write = blobWriter();
  let stopped: "full" | "sign-in" | "fallback" | undefined;
  let refusedPacks = 0;
  const failed = (hash: string, failure: FailureKind, retryAfterMs?: number): void =>
    report({ type: "failed", hash, failure, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });

  /** Store a body and report on it. */
  const store = async (item: ReplicaWorkerFillItem, data: ArrayBuffer): Promise<void> => {
    try {
      await write({
        hash: item.hash,
        kind: item.kind,
        bytes: item.bytes || data.byteLength,
        pinned: 0,
        mtime: Date.now(),
        present: 1,
        data,
      });
      report({ type: "filled", hash: item.hash });
    } catch (error) {
      storingFailed(item, error);
    }
  };
  const storingFailed = (item: ReplicaWorkerFillItem, error: unknown): void => {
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
  };

  const fetchOne = async (item: ReplicaWorkerFillItem): Promise<void> => {
    if (stopped === "fallback") return;
    const url = joinRemoteUrl(remoteBase, item.url);
    if (isAudioKind(item.kind)) {
      report({ type: "media", hash: item.hash, url, bytes: item.bytes });
      return;
    }
    if (stopped || gate.resting(Date.now()) || !persistBodyForKind(item.kind)) {
      report({ type: "skipped", hash: item.hash });
      return;
    }
    try {
      if (await hasBlob(item.hash)) {
        report({ type: "filled", hash: item.hash });
        return;
      }
    } catch (error) {
      storingFailed(item, error);
      return;
    }
    const answer = await fetchBody(item, url, sessionHeaders(url));
    switch (answer.kind) {
      case "body":
        gate.answered();
        await store(item, answer.data);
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
  };

  /** Take what the pack has, and return what is still to be asked for. */
  const fetchPack = async ({ pack, items }: FillStep): Promise<readonly ReplicaWorkerFillItem[]> => {
    if (pack === undefined || stopped || refusedPacks >= REFUSED_PACKS || gate.resting(Date.now())) return items;
    const url = joinRemoteUrl(remoteBase, pack);
    const left = new Map(items.map((item) => [item.hash, item]));
    const answer = await readPack(url, left, async (item, data) => {
      left.delete(item.hash);
      await store(item, data);
      return stopped === undefined;
    }, sessionHeaders(url));
    switch (answer.kind) {
      case "read":
        refusedPacks = 0;
        gate.answered();
        report({ type: "pack", pack });
        break;
      case "failed": {
        const { failure, retryAfterMs } = answer;
        if (failure === "refused") {
          refusedPacks += 1;
          gate.answered();
        } else gate.failed(Date.now(), retryAfterMs);
        report({ type: "pack", pack, failure, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });
        break;
      }
      case "sign-in":
        stopped = "sign-in";
        for (const { hash } of left.values()) report({ type: "skipped", hash, signIn: true });
        return [];
      case "stopped":
        break;
    }
    return [...left.values()];
  };

  for (const step of steps) {
    await poolMap(await fetchPack(step), TEXT_ART_CONCURRENCY, fetchOne);
  }
  if (stopped === "fallback") {
    report({ type: "fallback", reason: "indexeddb", items: steps.flatMap(({ items }) => items) });
  }
}
