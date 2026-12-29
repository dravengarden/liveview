// The audio of a whole book: whether the server makes it, and how far it is.

import type { SpeechCatalog } from "./voice-model.domain";

/** What the switch asks for, as it is sent and as it waits on this device. */
export interface AudioRequest {
  readonly on: boolean;
  /** The chapter to begin with: `<rendition>/<language>/<path in the book>`. */
  readonly first?: string;
}

interface Counts {
  /** Chapters in which something is spoken. */
  readonly total: number;
  readonly done: number;
  /** Queued, or being made. */
  readonly working: number;
  readonly failed: number;
}

/** The switch of a book and the audio of its editions. */
export interface BookAudio {
  readonly on: boolean;
  /** The reader's choice has not reached the server yet. */
  readonly waiting: boolean;
  /** By `<rendition>/<language>`. */
  readonly editions: Readonly<Record<string, Counts>>;
}

/** Null for a server that has no such switch, or cannot make audio. */
export function bookAudio(catalog: SpeechCatalog | null, request: AudioRequest | null): BookAudio | null {
  if (catalog?.audio_on === undefined || catalog.speech_engine === false) return null;
  const editions: Record<string, Counts> = {};
  for (const { id, default_voice, voices, silent, status: unnamed } of catalog.chapters) {
    if (silent) continue;
    const edition = id.split("/", 2).join("/");
    const status = voices.find((voice) => voice.id === default_voice)?.status ?? unnamed;
    const { total, done, working, failed } = editions[edition] ?? { total: 0, done: 0, working: 0, failed: 0 };
    editions[edition] = {
      total: total + 1,
      done: done + (status === "ready" ? 1 : 0),
      working: working + (status === "queued" || status === "running" ? 1 : 0),
      failed: failed + (status === "failed" ? 1 : 0),
    };
  }
  return { on: request?.on ?? catalog.audio_on, waiting: request !== null, editions };
}

/** What the reader sees of one edition. */
export type BookAudioState =
  | { readonly kind: "off"; readonly total: number; readonly done: number }
  /** Asked for on a device that has not reached the server since. */
  | { readonly kind: "requested" }
  | { readonly kind: "making"; readonly total: number; readonly done: number }
  | { readonly kind: "failed"; readonly failed: number }
  | { readonly kind: "made"; readonly total: number; readonly done: number };

/** Null where there is nothing to switch: an older server, or an edition in which
 *  nothing is spoken. */
export function bookAudioState(audio: BookAudio | null, rendition: string, lang: string): BookAudioState | null {
  const counts = audio?.editions[`${rendition}/${lang}`];
  if (!audio || !counts) return null;
  const { total, done, working, failed } = counts;
  if (!audio.on) return { kind: "off", total, done };
  if (audio.waiting) return { kind: "requested" };
  if (working > 0) return { kind: "making", total, done };
  return failed > 0 ? { kind: "failed", failed } : { kind: "made", total, done };
}

export const isWorking = (audio: BookAudio | null): boolean =>
  audio !== null && audio.on && Object.values(audio.editions).some(({ working }) => working > 0);
