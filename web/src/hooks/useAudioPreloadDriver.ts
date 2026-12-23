import { useAtomMount } from "@effect/atom-react";
import { libraryAudioSync } from "@/playback/playback.model.ts";

/** Keeps the offline audio library in sync while the calling app is mounted. */
export function useAudioPreloadDriver(): void {
  useAtomMount(libraryAudioSync);
}
