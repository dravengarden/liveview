// Playback vocabulary shared by the engine, its stores and every playback
// surface: what is loaded, the read-along and clock snapshots, the persisted
// resume pointer, and time formatting.

/** One chapter in the playing book's queue (drives next/prev + auto-advance). */
export interface Track {
  /** Virtual chapter path — the `<slug>/<aid>.spoken.md` script. */
  path: string;
  /** Display title for the chapter (current UI edition). */
  label: string;
}

/** What's currently loaded into the player (the book + chapter being narrated). */
export interface NowPlaying {
  bookSlug: string;
  bookLabel: string;
  /** Whether `/api/cover?book=<slug>` exists (for the mini-player artwork). */
  cover: boolean;
  chapterPath: string;
  chapterLabel: string;
  lang: string;
  rendition: string;
  voice?: string | undefined;
  marksHash?: string | undefined;
  /** The recording is of an older text, so nothing says which sentence is being
   *  read: the reader shows no position rather than a wrong one. */
  untimed?: true | undefined;
}

/** Read-along state of the playing chapter. Kept apart from the transport because
 *  `currentIdx` advances at every spoken sentence: as one value, it re-rendered
 *  every reader of the transport several times per minute. Only the read-along
 *  surfaces read it, through `playbackReadAlong`. */
export interface AudioReadAlong {
  /** Read-along sentences of the playing chapter, in spoken order. */
  sentences: string[];
  /** Transcript fetch finished without usable sentences; audio may still play. */
  transcriptUnavailable: boolean;
  /** Index of the sentence being spoken, or -1. */
  currentIdx: number;
}

/** The fast-ticking playback clock, deliberately apart from the transport.
 *  `currentTime` updates ~4×/s during playback; as one value with the transport
 *  it re-rendered every reader of that on every tick, which showed up as a hitch
 *  on play-start and steady jank while playing. Only the scrubbers, the mini progress dots and the
 *  read-along wipe need it — they read it via `useAudioTime()`. */
export interface AudioTime {
  currentTime: number;
  duration: number;
  /** Read fraction (0–1) WITHIN the current sentence — drives the karaoke
   *  read-so-far wipe. 0 when nothing is playing. */
  currentProgress: number;
}

/** mm:ss for the sync toast. */
export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The resume pointer: which book and chapter to resume, cross-device. */
export interface PersistedSession {
  nowPlaying: NowPlaying;
  queue: Track[];
  queueIndex: number;
}

/** The resume position: a chapter and its audio-seconds offset. */
export interface AudioPos {
  path: string;
  t: number;
  voice?: string | undefined;
  marksHash?: string | undefined;
  unit?: number | undefined;
}

/** Playback speeds offered by every rate control. */
export const RATES = [
  0.75,
  1,
  1.25,
  1.5,
  1.75,
  2,
  2.25,
  2.5,
  2.75,
  3,
  3.25,
  3.5,
  3.75,
];

export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec)) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}
