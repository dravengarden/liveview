// Audio this device kept while the server moved on: a chapter's new recording is
// listed but not downloaded, or its recording is not listed any more. The kept
// file plays until the new one is here.

import type { ChapterMedia } from "../audioMedia.domain.ts";
import type { VoiceChoice } from "./voice-model.domain.ts";

export interface KeptAudio {
  readonly audioHash: string;
  readonly audioBytes: number;
  /** Absent when the marks would point at the wrong sentences: the chapter's
   *  text changed since, or the marks are gone. */
  readonly marksHash: string | undefined;
  /** Whose voice it is, if this device noted it. */
  readonly voice: string | undefined;
  /** Listed as the chapter's default narration. */
  readonly standard: boolean;
  /** The recording that takes its place. */
  readonly replacedBy: string | undefined;
}

export interface KeptBook {
  /** By `<rendition>/<lang>/<rel>`, as the speech catalog names chapters. */
  readonly chapters: ReadonlyMap<string, readonly KeptAudio[]>;
  /** Whether a recording is on this device. */
  readonly stored: (hash: string) => boolean;
}

export const NOTHING_KEPT: KeptBook = { chapters: new Map(), stored: () => false };

export interface WantedAudio {
  readonly chapter: string;
  readonly voice?: Pick<VoiceChoice, "id" | "audio_hash">;
  readonly standardVoice?: string;
  /** What the chapter would play when it has no choice of voices. */
  readonly media?: ChapterMedia;
}

/** The kept recording to play instead of the wanted one. Undefined when the
 *  wanted one is here, and rather than another voice. */
export function keptFor(
  book: KeptBook,
  { chapter, voice, standardVoice, media }: WantedAudio,
): KeptAudio | undefined {
  const wanted = voice ? voice.audio_hash : media?.audioHash;
  if (wanted && book.stored(wanted)) return undefined;
  const kept = book.chapters.get(chapter) ?? [];
  return kept.find((audio) => wanted !== null && wanted !== undefined && audio.replacedBy === wanted) ??
    kept.find((audio) => voice !== undefined && audio.voice === voice.id) ??
    kept.find((audio) =>
      audio.standard && audio.voice === undefined && (!voice || voice.id === standardVoice)
    );
}
