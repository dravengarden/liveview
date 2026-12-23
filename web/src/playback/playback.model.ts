import { Effect } from "effect";
import { serviceAtom, storeAtom } from "@/app/store-atom.ts";
import { Playback } from "./playback.service.ts";

/** Loaded chapter, queue, play state, rate, sleep timer and voices. */
export const playbackTransport = storeAtom(
  "playback transport",
  Effect.map(Playback, (s) => s.transport),
);

/** Sentences and the spoken index; changes once per sentence. */
export const playbackReadAlong = storeAtom(
  "playback read-along",
  Effect.map(Playback, (s) => s.readAlong),
);

/** The stage of a narration being prepared, or null. */
export const playbackPreparation = storeAtom(
  "playback preparation",
  Effect.map(Playback, (s) => s.preparation),
);

/** Position and duration; changes about four times a second while playing.
 *  Read it only where the moving value is on screen. */
export const playbackClock = storeAtom(
  "playback clock",
  Effect.map(Playback, (s) => s.clock),
);

/** The engine's commands. Call them directly in the event handler: going
 *  through `AppRuntime.fn` would let the runtime decide when they run, and iOS
 *  refuses a `play()` that leaves the task of the tap. */
export const playbackCommands = serviceAtom(
  "playback commands",
  Effect.map(Playback, (s) => s.commands),
);
