// How much of a long list is mounted. A page is what the reader asked for; a
// batch is what one step of mounting may cost.

export const PAGE_SIZE = 40;
const BATCH_SIZE = 8;
/** Scroll positions remembered per list, oldest dropped first. */
const REMEMBERED_POSITIONS = 50;

/** Titles the Continue section starts with. */
export const CONTINUE_COLLAPSED = 4;

/** The first rows mounted for a new list. */
export const firstBatch = BATCH_SIZE;

/** Rows to mount after `mounted` have been painted. */
export const nextBatch = (mounted: number, wanted: number): number =>
  Math.min(mounted + BATCH_SIZE, wanted);

export function rememberPosition(positions: Map<string, number>, key: string, top: number): void {
  positions.set(key, top);
  if (positions.size > REMEMBERED_POSITIONS) positions.delete(positions.keys().next().value!);
}
