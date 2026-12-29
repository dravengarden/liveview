// The system may delete the database of a web view or a browser when it needs
// room. The app then starts like a new one, so a mark outside the database says
// that there was a library.

import { memoryStore, type ReadableStore } from "../_store/store.domain.ts";
import { onPathIndexAdopted, pathRecords } from "./path-index.ts";

const MARK = "lv.replica.library";

const evicted = memoryStore(false);

/** The downloads of an earlier session are gone, and were not when it was last
 *  told. The next manifest brings them back like the first one. */
export const libraryEvicted: ReadableStore<boolean> = evicted;

let hadLibrary = false;

function note(): void {
  if (hadLibrary || pathRecords().size === 0) return;
  hadLibrary = true;
  try {
    localStorage.setItem(MARK, "1");
  } catch {
    // Without storage there is nobody to tell later either.
  }
}

/** Compare the stored library with the mark, once it has been read. */
export function noticeEviction(): void {
  onPathIndexAdopted(note);
  if (pathRecords().size > 0) return note();
  hadLibrary = false;
  try {
    if (localStorage.getItem(MARK) === null) return;
    localStorage.removeItem(MARK);
  } catch {
    return;
  }
  evicted.set(true);
}
