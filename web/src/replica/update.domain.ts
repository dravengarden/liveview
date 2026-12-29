// What an update does to the paths this device serves. A version the device
// holds is served until the version that replaces it is stored too, so an
// update that stops half-way takes nothing away.

import { imageRecords, type ListedFiles, listedFiles } from "./chapter-images.domain.ts";
import type { BodyVersion, PathRecord, Resource } from "./schema.domain.ts";

type Stored = (hash: string) => boolean;

/** The version of a path that the server publishes. */
export function listedVersion(rec: PathRecord): BodyVersion {
  return rec.next ?? rec;
}

const isMedia = (kind: string): boolean => kind === "audio" || kind === "marks" || kind === "bundle";
const isChapterText = (kind: string): boolean =>
  kind === "document" || kind === "text" || kind === "spoken" || kind === "units";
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
    return [doc, `${doc}#spoken`, `${doc}#units`, `${doc}#document`];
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
  return members.some((rec) => rec.kind !== "marks" && rec.kind !== "bundle" && stored(rec.hash));
}

/** Servers have listed a transcript and units for HTML chapters, and answer 400
 *  for them. */
export function neverServed({ path, kind }: Pick<Resource, "path" | "kind">): boolean {
  return (kind === "spoken" || kind === "units") && /\.html?$/i.test(withoutFragment(path));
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
  /** The images that the stored text of the chapter at `path` names; undefined
   *  while it is not known, and then the chapter waits. */
  readonly images: (path: string, hash: string) => readonly string[] | undefined;
  /** Whether waiting for a body is pointless: the server keeps failing to give
   *  it, while it does answer. */
  readonly givenUp: (hash: string) => boolean;
  /** The recording the player has open: neither replaced nor dropped. */
  readonly inUse: string | undefined;
}

/** The stored texts whose images decide about an update, with their version. */
export function textsInQuestion(records: ReadonlyMap<string, PathRecord>): readonly PathRecord[] {
  const shrunk = shrunkBooks(records);
  return [...records.values()].filter((rec) =>
    rec.kind === "text" && !rec.unlisted && (rec.next !== undefined || shrunk.has(slugOf(rec.path)))
  ).map((rec) => ({ path: rec.path, ...listedVersion(rec) }));
}

/**
 * The path records after the server published `resources`. Changed paths whose
 * group is stored keep serving it, with the new version in `next`; paths the
 * server dropped stay `unlisted` for as long as something still needs them.
 */
export function planUpdate(
  before: ReadonlyMap<string, PathRecord>,
  resources: readonly Resource[],
  stored: Stored,
  options: SettleOptions,
): Map<string, PathRecord> {
  // What the last update left ready is what this device has now.
  const previous = applied(before, settle(before, stored, options).changes);
  const records = new Map<string, PathRecord>();
  for (const listed of resources) {
    const { path, hash, ...rest } = listed;
    const old = previous.get(path);
    const kept = old !== undefined && old.hash !== hash &&
      groupStored(groupMembers(previous, old), stored);
    records.set(path, kept ? { ...served(previous, old), next: { hash, ...rest } } : listed);
  }
  for (const [path, old] of previous) {
    if (records.has(path)) continue;
    const keep = isMedia(old.kind)
      ? groupStored(groupMembers(previous, old), stored)
      : stored(old.hash);
    if (keep) records.set(path, { ...served(previous, old), unlisted: 1 });
  }
  return applied(records, settle(records, stored, options).changes);
}

/** The records with the changes made. */
export function applied(
  records: ReadonlyMap<string, PathRecord>,
  changes: readonly PathChange[],
): Map<string, PathRecord> {
  const after = new Map(records);
  for (const { path, record } of changes) {
    if (record) after.set(path, record);
    else after.delete(path);
  }
  return after;
}

/** The version in use, without what an earlier update said about it. */
function served(previous: ReadonlyMap<string, PathRecord>, old: PathRecord): PathRecord {
  const { path, hash, kind, bytes, url } = old;
  const madeFor = isMedia(kind) ? old.madeFor ?? transcriptHash(previous, path) : undefined;
  return { path, hash, kind, bytes, url, ...(old.recording ? { recording: old.recording } : {}), ...(old.mime ? { mime: old.mime } : {}), ...(old.dependencies ? { dependencies: old.dependencies } : {}), ...(madeFor === undefined ? {} : { madeFor }) };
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

/** Whether a stored chapter text finds its images here, in any version. */
function imagesHere(
  files: ListedFiles,
  path: string,
  hash: string,
  stored: Stored,
  { images, givenUp }: SettleOptions,
): boolean {
  if (files.size === 0) return true;
  return images(path, hash)?.every((image) => {
    const listed = imageRecords(files, path, image);
    return listed.length === 0 || listed.some((rec) =>
      stored(rec.hash) || stored(listedVersion(rec).hash) || givenUp(listedVersion(rec).hash)
    );
  }) ?? false;
}

/**
 * What can move to the listed version now: groups that are stored completely,
 * a chapter with the images it names, and groups of which nothing is left to
 * protect. Lists go last, because a list
 * that no longer names a stored chapter hides it.
 */
export function settle(
  records: ReadonlyMap<string, PathRecord>,
  stored: Stored,
  options: SettleOptions,
): Settled {
  const files = listedFiles(records);
  const playing = (members: readonly PathRecord[]): boolean =>
    members.some(({ hash }) => hash === options.inUse);
  const changes: PathChange[] = [];
  const lists: PathChange[] = [];
  const decided = new Set<string>();
  let readingWaits = false;
  for (const rec of records.values()) {
    if (!rec.next || decided.has(rec.path)) continue;
    const members = groupMembers(records, rec);
    for (const member of members) decided.add(member.path);
    if (playing(members)) continue;
    const listed = members.filter((member) => !member.unlisted);
    // The rest of a group is of no use without its text or its recording.
    const leader = members.find(({ kind }) => kind === "text" || kind === "audio");
    const orphaned = leader?.next !== undefined && !stored(leader.hash) && stored(leader.next.hash);
    const completeDocument = listed.every((member) => {
      const version = listedVersion(member);
      return version.kind !== "document" || (stored(version.hash) && version.dependencies?.every(stored));
    });
    const ready = completeDocument && (orphaned || !groupStored(members, stored) || listed.every((member) => {
      const { hash, kind } = listedVersion(member);
      if (kind === "text") return stored(hash) && imagesHere(files, member.path, hash, stored, options);
      return stored(hash) || (isChapterText(kind) && options.givenUp(hash));
    }));
    if (!ready) {
      readingWaits ||= isReading(rec.kind);
      continue;
    }
    const target = rec.kind === "list" ? lists : changes;
    for (const member of listed) {
      if (member.next) target.push({ path: member.path, record: { path: member.path, ...member.next } });
    }
  }
  if (lists.length > 0 && options.complete && replacementsMissing(records, files, stored, options)) readingWaits = true;
  else changes.push(...lists);
  if (readingWaits) return { changes };
  // A publisher can turn V2 off while this device holds only the rendered
  // document. Keep its dependencies too, in any iteration order.
  for (const rec of records.values()) {
    if (!rec.unlisted || rec.kind !== "document") continue;
    const chapter = records.get(chapterOf(rec.path));
    if (chapter && !chapter.unlisted && !stored(listedVersion(chapter).hash)) return { changes };
  }
  // Everything a reader navigates by is current: what only the old lists and
  // chapters led to can go. Audio stays while its chapter is in the library.
  for (const rec of records.values()) {
    if (!rec.unlisted) continue;
    const chapter = records.get(chapterOf(rec.path));
    if (isMedia(rec.kind) && !rec.path.endsWith("@recording") && chapter && !chapter.unlisted) continue;
    if (playing(groupMembers(records, rec))) continue;
    changes.push({ path: rec.path, record: undefined });
  }
  return { changes };
}

const slugOf = (path: string): string => path.slice(0, path.indexOf("/"));

/** The books that a stored chapter left. */
function shrunkBooks(records: ReadonlyMap<string, PathRecord>): ReadonlySet<string> {
  const shrunk = new Set<string>();
  for (const rec of records.values()) {
    if (rec.unlisted && rec.kind === "text") shrunk.add(slugOf(rec.path));
  }
  return shrunk;
}

/** A chapter that left a book may have moved within it: until every chapter the
 *  book lists is stored, its old place is the only one that opens. */
function replacementsMissing(
  records: ReadonlyMap<string, PathRecord>,
  files: ListedFiles,
  stored: Stored,
  options: SettleOptions,
): boolean {
  const shrunk = shrunkBooks(records);
  if (shrunk.size === 0) return false;
  for (const rec of records.values()) {
    if (rec.kind !== "text" || rec.unlisted || !shrunk.has(slugOf(rec.path))) continue;
    const { hash } = listedVersion(rec);
    if (!stored(hash) || !imagesHere(files, rec.path, hash, stored, options)) return true;
  }
  return false;
}

/** Whether the applied root is still incomplete here. Audio does not count: it
 *  is downloaded by choice and may stay behind for good. */
export function awaitsBodies(records: Iterable<PathRecord>): boolean {
  for (const rec of records) if (rec.next && !isMedia(rec.kind)) return true;
  return false;
}
