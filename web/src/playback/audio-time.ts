import { useAtomValue } from "@effect/atom-react";
import type { Atom } from "effect/reactivity";
import { useSyncExternalStore } from "react";
import type { ReadableStore } from "@/_store/store.domain.ts";
import type { AudioTime } from "@/audio/playback.domain.ts";
import { playbackClockSource, waitingClockSource } from "./playback.model.ts";

const unfollowed = (): () => void => () => undefined;

/** The store's current value; its changes re-render only while `followed`.
 *
 *  Reads the store itself rather than an atom over it. A chapter change commits
 *  the transport before the clock notifies, and this read already sees the new
 *  chapter's position then, never the previous one's. */
function useFollowed<T>(source: Atom.Atom<ReadableStore<T>>, followed: boolean): T {
  const store = useAtomValue(source);
  return useSyncExternalStore(followed ? store.subscribe : unfollowed, store.get, store.get);
}

/** The playback clock, about four times a second. Call it only where the moving
 *  value is on screen, and pass `false` while that surface is not shown. */
export function useAudioTime(followed = true): AudioTime {
  return useFollowed(playbackClockSource, followed);
}

/** The time of day, once a second while `followed`. */
export function useWaitingTime(followed: boolean): number {
  return useFollowed(waitingClockSource, followed);
}
