// When many bodies are asked for in one answer. `/api/pack` holds every list of
// the library, `/api/pack/<slug>` the texts of one book with their transcripts,
// units and marks.

/** A listed body that the device lacks. */
export interface ReplicaWorkerFillItem {
  hash: string;
  url: string;
  kind: string;
  bytes: number;
  /** The slug of the book, for what a pack of the book may hold. */
  book?: string;
}

/** With this many missing, or fewer, single requests are as quick. */
export const FEW = 20;

/** A pack is the whole book. For less than this share of its bodies, what the
 *  device already has would be most of the transfer. */
const WORTH = 1 / 4;

/** One part of a batch. The parts are fetched one after the other. */
export interface FillStep {
  /** The pack to look in first; what it does not have is asked for singly. */
  readonly pack?: string;
  readonly items: readonly ReplicaWorkerFillItem[];
}

/** Marks change without the text, and then the pack still has the old ones. */
export const isChapterBody = (kind: string): boolean =>
  kind === "text" || kind === "spoken" || kind === "units";
const isInBookPack = (kind: string): boolean => isChapterBody(kind) || kind === "marks";

export interface PackRules {
  /** How many texts, transcripts and units the library lists for a book. */
  listed(book: string): number;
  /** Whether this pack may be asked for now. */
  mayTry(pack: string): boolean;
  /** A body that failed before is asked for by itself: a pack that did not
   *  have it would be fetched for it again and again. */
  failedBefore(hash: string): boolean;
}

/** The order in which to fetch what is missing, and what to fetch together. */
export function fillSteps(missing: readonly ReplicaWorkerFillItem[], rules: PackRules): FillStep[] {
  const lists: ReplicaWorkerFillItem[] = [];
  const books = new Map<string, ReplicaWorkerFillItem[]>();
  const single: ReplicaWorkerFillItem[] = [];
  for (const item of missing) {
    if (rules.failedBefore(item.hash)) single.push(item);
    else if (item.kind === "list") lists.push(item);
    else if (item.book !== undefined && isInBookPack(item.kind)) {
      const known = books.get(item.book);
      if (known) known.push(item);
      else books.set(item.book, [item]);
    } else single.push(item);
  }
  const packs: FillStep[] = [];
  const listPack = "/api/pack";
  if (lists.length > FEW && rules.mayTry(listPack)) packs.push({ pack: listPack, items: lists });
  else single.push(...lists);
  const bookPacks: FillStep[] = [];
  for (const [book, items] of books) {
    const pack = `/api/pack/${encodeURIComponent(book)}`;
    const texts = items.filter(({ kind }) => isChapterBody(kind)).length;
    if (texts > FEW && texts >= rules.listed(book) * WORTH && rules.mayTry(pack)) {
      bookPacks.push({ pack, items });
    } else single.push(...items);
  }
  // Finish each phase before concurrent pictures can consume the quota.
  const phases: FillStep[] = [];
  const pending = new Map<string, ReplicaWorkerFillItem[]>();
  for (const item of single) {
    const items = pending.get(item.kind);
    if (items) items.push(item);
    else pending.set(item.kind, [item]);
  }
  const take = (...kinds: string[]): void => {
    const items = kinds.flatMap((kind) => pending.get(kind) ?? []);
    for (const kind of kinds) pending.delete(kind);
    if (items.length) phases.push({ items });
  };
  phases.push(...packs);
  take("list");
  take("text");
  phases.push(...bookPacks);
  take("document");
  take("dependency");
  take("spoken", "units", "marks");
  take("card-backdrop");
  take(...pending.keys());
  return phases;
}
