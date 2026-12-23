import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import type { AudioTime } from "@/audio/playback.domain.ts";
import { playbackClock } from "@/playback/playback.model.ts";

const STOPPED: AudioTime = { currentTime: 0, duration: 0, currentProgress: 0 };
const stoppedClock = Atom.make(STOPPED);

/** The playback clock while `active`; otherwise a clock that never ticks, so the
 *  caller is not rendered four times a second for a value it does not use. */
export function useAudioTime(active: boolean): AudioTime {
  return useAtomValue(active ? playbackClock : stoppedClock);
}
