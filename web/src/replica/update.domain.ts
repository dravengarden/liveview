// What an update does to the paths this device serves. A version the device
// holds is served until the version that replaces it is stored too, so an
// update that stops half-way takes nothing away.

import type { BodyVersion, PathRecord, Resource } from "./schema.domain.ts";

type Stored = (hash: string) => boolean;

/** The version of a path that the server publishes. */
export function listedVersion(rec: PathRecord): BodyVersion {
  return rec.next ?? rec;
}

const isMedia = (kind: string): boolean => kind === "audio" || kind === "marks";
const isChapterText = (kind: string): boolean =>
  kind === "text" || kind === "spoken" || kind === "units";
/** What a reader opens a book and a chapter through. */
const isReading = (kind: string): boolean => kind === "list" || isChapterText(kind);

/** `<doc>#audio` → `<doc>`. */
function withoutFragment(path: string): string {
  const at = path.lastIndexOf("#");
  return at < 0 ? path : path.slice(0, at);
}

/** The chapter that a chapter resource belongs to. Another voice's audio is
 *  listed as `<slug>/<rendition>/<lang>/@speech/<profile>/<rel>#audio@<profile>`. */
export function chapterOf(path: string): string {
  const doc = withoutFragment(path);
  const at = path.indexOf("@", doc.length);
  return at < 0 ? doc : doc.replace(`/@speech/${path.slice(at + 1)}/`, "/");
}

/** Every path that must change version together with this one: a chapter's text,
 *  transcript and units; a recording and its marks. */
export function groupPaths(rec: Pick<PathRecord, "path" | "kind">): readonly string[] {
  if (isChapterText(rec.kind)) {
    const doc = withoutFragment(rec.path);
    return [doc, `${doc}#spoken`, `${doc}#units`];
  }
  if (isMedia(rec.kind)) {
    const doc = withoutFragment(rec.path);
    const voice = rec.path.slice(doc.length).replace(/^#(audio|marks)/, "");
    return [`${doc}#audio${voice}`, `${doc}#marks${voice}`];
  }
  return [rec.path];
}

function groupMembers(
  records: ReadonlyMap<string, PathRecord>,
  rec: Pick<PathRecord, "path" | "kind">,
): PathRecord[] {
  return groupPaths(rec).flatMap((path) => records.get(path) ?? []);
}

/** Whether losing the group would lose something: marks without their recording
 *  are worth nothing. */
function groupStored(members: readonly PathRecord[], stored: Stored): boolean {
  return members.some((rec) => rec.kind !== "marks" && stored(rec.hash));
}

/** The transcript address that marks of this chapter are made for. */
export function transcriptHash(
  records: ReadonlyMap<string, PathRecord>,
  path: string,
): string | undefined {
  const doc = chapterOf(path);
  return (records.get(`${doc}#spoken`) ?? records.get(doc))?.hash;
}

export interface SettleOptions {
  /** This device downloads everything the server lists. */
  readonly complete: boolean;
}

/**
 * The path records after the server published `resources`. Changed paths whose
 * group is stored keep serving it, with the new version in `next`; paths the
 * server dropped stay `unlisted` for as long as something still needs them.
 */
export function planUpdate(
  previous: ReadonlyMap<string, PathRecord>,
  resources: readonly Resource[],
  stored: Stored,
  options: SettleOptions,
): Map<string, PathRecord> {
  const records = new Map<string, PathRecord>();
  for (const { path, hash, kind, bytes, url } of resources) {
    const listed: PathRecord = { path, hash, kind, bytes, url };
    const old = previous.get(path);
    const kept = old !== undefined && old.hash !== hash &&
      groupStored(groupMembers(previous, old), stored);
    records.set(path, kept ? { ...served(previous, old), next: { hash, kind, bytes, url } } : listed);
  }
  for (const [path, old] of previous) {
    if (records.has(path)) continue;
    const keep = isMedia(old.kind)
      ? groupStored(groupMembers(previous, old), stored)
      : stored(old.hash);
    if (keep) records.set(path, { ...served(previous, old), unlisted: 1 });
  }
  for (const rec of settle(records, stored, options).changes) {
    if (rec.record) records.set(rec.path, rec.record);
    else records.delete(rec.path);
  }
  return records;
}

/** The version in use, without what an earlier update said about it. */
function served(previous: ReadonlyMap<string, PathRecord>, old: PathRecord): PathRecord {
  const { path, hash, kind, bytes, url } = old;
  const madeFor = isMedia(kind) ? old.madeFor ?? transcriptHash(previous, path) : undefined;
  return { path, hash, kind, bytes, url, ...(madeFor === undefined ? {} : { madeFor }) };
}

export interface PathChange {
  readonly path: string;
  /** The record to store, or undefined to drop the path. */
  readonly record: PathRecord | undefined;
}

/** Changes of one group are neighbours, and groups never depend on a later one. */
export interface Settled {
  readonly changes: readonly PathChange[];
}

/**
 * What can move to the listed version now: groups that are stored completely,
 * and groups of which nothing is left to protect. Lists go last, because a list
 * that no longer names a stored chapter hides it.
 */
export function settle(
  records: ReadonlyMap<string, PathRecord>,
  stored: Stored,
  { complete }: SettleOptions,
): Settled {
  const changes: PathChange[] = [];
  const lists: PathChange[] = [];
  const decided = new Set<string>();
  let readingWaits = false;
  for (const rec of records.values()) {
    if (!rec.next || decided.has(rec.path)) continue;
    const members = groupMembers(records, rec);
    for (const member of members) decided.add(member.path);
    const listed = members.filter((member) => !member.unlisted);
    const ready = !groupStored(members, stored) ||
      listed.every((member) => stored(listedVersion(member).hash));
    if (!ready) {
      readingWaits ||= isReading(rec.kind);
      continue;
    }
    const target = rec.kind === "list" ? lists : changes;
    for (const member of listed) {
      if (member.next) target.push({ path: member.path, record: { path: member.path, ...member.next } });
    }
  }
  if (lists.length > 0 && complete && replacementsMissing(records, stored)) readingWaits = true;
  else changes.push(...lists);
  if (readingWaits) return { changes };
  // Everything a reader navigates by is current: what only the old lists and
  // chapters led to can go. Audio stays while its chapter is in the library.
  for (const rec of records.values()) {
    if (!rec.unlisted) continue;
    const chapter = records.get(chapterOf(rec.path));
    if (isMedia(rec.kind) && chapter && !chapter.unlisted) continue;
    changes.push({ path: rec.path, record: undefined });
  }
  return { changes };
}

/** A chapter that left a book may have moved within it: until every chapter the
 *  book lists is stored, its old place is the only one that opens. */
function replacementsMissing(records: ReadonlyMap<string, PathRecord>, stored: Stored): boolean {
  const slug = (path: string): string => path.slice(0, path.indexOf("/"));
  const shrunk = new Set<string>();
  for (const rec of records.values()) {
    if (rec.unlisted && rec.kind === "text") shrunk.add(slug(rec.path));
  }
  if (shrunk.size === 0) return false;
  for (const rec of records.values()) {
    if (
      rec.kind === "text" && !rec.unlisted && shrunk.has(slug(rec.path)) &&
      !stored(listedVersion(rec).hash)
    ) return true;
  }
  return false;
}

/** Whether the applied root is still incomplete here. Audio does not count: it
 *  is downloaded by choice and may stay behind for good. */
export function awaitsBodies(records: Iterable<PathRecord>): boolean {
  for (const rec of records) if (rec.next && !isMedia(rec.kind)) return true;
  return false;
}
