import type { NativeAudioTrack, NativePlaybackSnapshot } from "../native-audio.domain.ts";
import type { NowPlaying, Track } from "./playback.domain.ts";
import { selectPreferredVoice, type ChapterVoices } from "./voice-model.domain.ts";
import { type KeptAudio, type KeptBook, keptFor, NOTHING_KEPT } from "./kept-audio.domain.ts";
import type { ChapterMedia } from "../audioMedia.domain.ts";

export const NATIVE_QUEUE_BATCH = 16;

/** Stage the next two batches before play. Yield between later batches so
 * long books stay responsive, and leave earlier chapters until last. */
export function* nativeQueueBatches(count: number, index: number) {
  for (const [from, to] of [[index + 1, count], [0, index]] as const) {
    for (let start = from; start < to; start += NATIVE_QUEUE_BATCH) {
      yield { start, end: Math.min(start + NATIVE_QUEUE_BATCH, to), yieldAfter: start !== index + 1 };
    }
  }
}

export function nativeTrack(
  np: NowPlaying, media: ChapterMedia, position: number, rate: number, origin: string, last: boolean,
): NativeAudioTrack {
  const query = new URLSearchParams({ path: np.chapterPath, lang: np.lang, rendition: np.rendition });
  return {
    url: media.audioHash ? `${origin}/api/blob/${media.audioHash}` : `${origin}/api/audio?${query}${last ? "&tail=bookend" : ""}`,
    ...(media.audioHash ? { hash: media.audioHash } : {}),
    ...(media.audioBytes ? { bytes: media.audioBytes } : {}),
    position, rate, title: np.chapterLabel, artist: np.bookLabel, album: np.bookLabel,
    artworkUrl: `${origin}/api/artwork?book=${encodeURIComponent(np.bookSlug)}`,
    context: JSON.stringify(np),
  };
}

/** What a kept recording makes of the playing chapter. */
export function keptIdentity(voice: string, kept: KeptAudio): Pick<NowPlaying, "voice" | "marksHash" | "untimed"> {
  return { voice, marksHash: kept.marksHash, ...(kept.marksHash === undefined ? { untimed: true } : {}) };
}

/** The book, without what is true of its current chapter's recording only. */
export function withoutTiming(np: NowPlaying): NowPlaying {
  const { untimed: _untimed, ...rest } = np;
  return rest;
}

/** Resolve from one voice snapshot, without per-track IDB/timing/network reads.
 * A not-yet-generated selected voice is a hole, never another voice's audio. */
export function queuedNativeTrack(
  base: NowPlaying, track: Track, catalog: ReadonlyMap<string, ChapterVoices> | null, preference: string | null,
  rate: number, origin: string, last: boolean,
  resume: (np: NowPlaying) => number = () => 0,
  kept: KeptBook = NOTHING_KEPT,
  indexedMedia?: (rel: string) => ChapterMedia | undefined,
): NativeAudioTrack | null {
  const rel = track.path.startsWith(`${base.bookSlug}/`) ? track.path.slice(base.bookSlug.length + 1) : track.path;
  const id = `${base.rendition}/${base.lang}/${rel}`;
  const chapter = catalog?.get(id);
  // A missing offline catalog can only continue an unqualified listen.
  // A known spine gap or a named voice must never fall back to a default.
  if (!chapter && (catalog || preference || base.voice)) return null;
  if (chapter?.silent) return null;
  // Books without speech settings report readiness on the chapter itself.
  // Match foreground playback's unqualified resume key and canonical media.
  if (!chapter || (!chapter.recording && chapter.voices.length === 0)) {
    const media = indexedMedia?.(rel) ?? {};
    const held = keptFor(kept, { chapter: id, media });
    const ready = chapter?.status === "ready" || (chapter?.status === undefined && !!media.audioHash);
    if (!held && !ready) return null;
    const np: NowPlaying = {
      ...withoutTiming(base), chapterPath: track.path, chapterLabel: track.label,
      voice: undefined, marksHash: undefined,
      ...(held && !held.marksHash ? { untimed: true } : {}),
    };
    const source = held ? { audioHash: held.audioHash, audioBytes: held.audioBytes } : media;
    return nativeTrack(np, source, resume(np), rate, origin, last);
  }
  const voice = selectPreferredVoice(chapter, preference);
  const own = keptFor(kept, {
    chapter: chapter.id, standardVoice: chapter.default_voice, ...(voice ? { voice } : {}),
  });
  if (voice && own) {
    const np = { ...withoutTiming(base), chapterPath: track.path, chapterLabel: track.label, ...keptIdentity(voice.id, own) };
    return nativeTrack(np, { audioHash: own.audioHash, audioBytes: own.audioBytes }, resume(np), rate, origin, last);
  }
  if (voice?.status !== "ready" || !voice.audio_hash) return null;
  const np: NowPlaying = {
    ...withoutTiming(base), chapterPath: track.path, chapterLabel: track.label, voice: voice.id,
    marksHash: voice.marks_hash || undefined, ...(!voice.marks_hash ? { untimed: true } : {}),
  };
  return nativeTrack(np, {
    audioHash: voice.audio_hash,
    ...(voice.bytes ? { audioBytes: voice.bytes } : {}),
  }, resume(np), rate, origin, last);
}

/** Generic host contexts are untrusted on the wire; never adopt a malformed one. */
export function nativeNowPlaying(context: string | null | undefined): NowPlaying | null {
  if (!context) return null;
  try {
    const value: unknown = JSON.parse(context);
    if (!value || typeof value !== "object") return null;
    const np = value as Record<string, unknown>;
    if (["bookSlug", "bookLabel", "chapterPath", "chapterLabel", "lang", "rendition"].some(key => typeof np[key] !== "string")) return null;
    if (typeof np["cover"] !== "boolean" || (np["voice"] !== undefined && typeof np["voice"] !== "string") ||
        (np["marksHash"] !== undefined && typeof np["marksHash"] !== "string")) return null;
    return np as unknown as NowPlaying;
  } catch { return null; }
}

/** A late event from an old source cannot advance or overwrite the new source. */
export function nativeEventMatches(
  event: { queueId?: string; index?: number }, queueId: string | null, index: number,
): boolean {
  return !event.queueId || (event.queueId === queueId && (event.index === undefined || event.index === index));
}

export function nativeSessionQueue(snapshot: NativePlaybackSnapshot, saved: { nowPlaying: NowPlaying; queue: Track[] } | null): Track[] {
  const np = nativeNowPlaying(snapshot.context);
  if (!np || !saved) return [];
  const prev = saved.nowPlaying;
  return prev.bookSlug === np.bookSlug && prev.lang === np.lang && prev.rendition === np.rendition &&
      saved.queue[snapshot.index]?.path === np.chapterPath
    ? saved.queue : [];
}
