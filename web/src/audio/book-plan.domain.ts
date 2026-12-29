import type { ChapterAudioInfo } from "./contents.domain";
import type { AudioDownload } from "./preload.domain";

/** What to preload for the open book: all its chapters in order, the generated files of the
 *  selected voice, and the chapter the listener is at. */
export interface BookAudioPlan {
  readonly paths: readonly string[];
  readonly jobs: readonly AudioDownload[];
  readonly focus: string | null;
}

export function bookAudioPlan(
  spine: readonly string[],
  rows: ReadonlyMap<string, ChapterAudioInfo>,
  focus: string | null,
): BookAudioPlan {
  return {
    paths: spine,
    jobs: [...rows].flatMap(([path, { voice }]) =>
      voice.status === "ready" && voice.audio_hash && voice.marks_hash
        ? [{ path, hash: voice.audio_hash, marksHash: voice.marks_hash, bytes: voice.bytes ?? 0, voice: voice.id }]
        : []
    ),
    focus,
  };
}
