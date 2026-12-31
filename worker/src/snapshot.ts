import { empty, now } from "./store.ts";
export type Revision = { family: string; root: string; docs: boolean | null };
type Parts = Record<string, { offset: number; length: number }>;
type Snapshot = Revision & { at: number; generation?: string; parts?: Parts };
export type Selection = Revision & { ticket?: string; generation?: string; parts?: Parts };
const interval = 60;

// LiveHub serializes selection and commit across isolates. No reads of partially
// written sets, even after eviction or a failed R2 put.
export function coordinate(kv: SyncKvStorage, op: string, incoming: Selection, build: boolean, t = now()) {
  if (op === "/invalidate") {
    kv.delete("complete");
    kv.delete("lease");
    return empty();
  }
  const last = kv.get<Snapshot>("complete");
  const lease = kv.get<Selection & { at: number }>("lease");
  if (op === "/commit") {
    if (!lease || lease.ticket !== incoming.ticket) return empty(409);
    kv.put("complete", {
      family: lease.family,
      root: lease.root,
      docs: incoming.docs,
      generation: lease.ticket,
      parts: incoming.parts,
      at: t,
    });
    kv.delete("lease");
    return empty();
  }
  if (
    last &&
    last.family === incoming.family &&
    (t - last.at < interval || (last.root === incoming.root && t - last.at < 29 * 86400))
  )
    return Response.json(last);
  if (last?.family === incoming.family) incoming.docs = last.docs;
  // During speech, even a root probe must finish the replacement before
  // announcing it. Other readers can keep serving the last complete set.
  const previous = last?.family === incoming.family ? last : undefined;
  if (!build && !previous) return Response.json(incoming);
  if (lease && lease.family === incoming.family && t - lease.at < 60)
    return previous ? Response.json(previous) : empty(503, { "retry-after": "1" });
  const next = { ...incoming, at: t, ticket: crypto.randomUUID() };
  kv.put("lease", next);
  return Response.json(next);
}
