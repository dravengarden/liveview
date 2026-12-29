import { enqueueCacheDelete } from "./media-bridge.ts";
import { mutateWorklistUnlocked } from "./worklist.ts";

/** Hand queued audio deletions to the audio store. What it does not take stays
 *  on the worklist for the next start. Call it holding the worklist lock. */
export async function postEvictions(hashes: readonly string[]): Promise<void> {
  const posted = new Set(hashes.filter((hash) => enqueueCacheDelete(hash)));
  if (posted.size === 0) return;
  await mutateWorklistUnlocked((wl) => {
    wl.evict = wl.evict.filter((hash) => !posted.has(hash));
  });
}
