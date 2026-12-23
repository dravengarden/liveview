import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { readingOffline, storedTextPaths } from "@/sync/sync.model.ts";

/** Whether reads cannot reach the server, kept current as connectivity changes. */
export function useReadingOffline(): boolean {
  return useAtomValue(readingOffline);
}

const notOffline: Atom.Atom<ReadonlySet<string> | null> = Atom.make(null);

/**
 * The replica paths of downloaded text chapters while `active`, else `null`.
 * `null` also means "cannot tell", which callers treat as available.
 */
export function useStoredTextPaths(
  active: boolean,
): ReadonlySet<string> | null {
  return useAtomValue(active ? storedTextPaths : notOffline);
}
