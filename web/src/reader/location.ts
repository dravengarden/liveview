// Reader location persistence: the URL hash deep link and the device-local
// resume slot used when the native shell relaunches without a hash. The pure
// rules live in location.domain.ts; these four functions touch `window`.

import {
  buildHash,
  type HashState,
  parseHash,
  parseResume,
  type ResumeLocation,
} from "./location.domain";

export function getHashState(): HashState {
  return parseHash(window.location.hash);
}

export function writeHash(
  path: string | null,
  lang: string | null,
  rendition: string | null,
  replace: boolean,
): void {
  const h = buildHash(path, lang, rendition);
  const url = h || window.location.pathname;
  if (replace) {
    window.history.replaceState(null, "", url);
  } else {
    window.history.pushState(null, "", url);
  }
}

// Device-local "resume where I left off". The native shell reopens the BASE
// url (no hash) on a cold relaunch, so the last reading location is stashed
// here and re-entered on a hash-less load. Cleared on return to the shelf, so
// relaunching from the shelf stays on the shelf. The scroll position within
// the chapter is restored separately from the progress store.
const RESUME_KEY = "lv-resume";

export function readResume(): ResumeLocation | null {
  try {
    return parseResume(localStorage.getItem(RESUME_KEY));
  } catch {
    // Unavailable (private mode) — resume is best-effort.
    return null;
  }
}

export function writeResume(loc: ResumeLocation | null): void {
  try {
    if (loc) localStorage.setItem(RESUME_KEY, JSON.stringify(loc));
    else localStorage.removeItem(RESUME_KEY);
  } catch {
    // Best-effort; ignore storage failures.
  }
}
