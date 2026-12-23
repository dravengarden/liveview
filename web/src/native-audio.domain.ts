// Wire shapes of the native audio bridge (see native-audio.ts).

/** A track to load into the native player. */
export interface NativeAudioTrack {
  /** Absolute media URL (the native URLSession can't resolve a relative path). */
  readonly url: string;
  /** Content hash (manifest audio_hash) — the offline cache key, so the same
   *  audio dedups + survives a re-render. Omit/empty ⇒ native keys by the URL. */
  readonly hash?: string;
  /** Exact body length from the DAG/manifest. Optional for older web bundles. */
  readonly bytes?: number;
  /** Resume position in seconds (0 = from the start). */
  readonly position: number;
  /** Playback rate (1 = normal). */
  readonly rate: number;
  /** Now-playing metadata for the lock screen. */
  readonly title: string;
  readonly artist: string;
  readonly album: string;
  /** Absolute artwork PNG URL (not data:/blob: — iOS needs a real URL). */
  readonly artworkUrl: string;
  /** Opaque reader identity, echoed when native advances without JavaScript. */
  readonly context?: string;
  readonly queue?: { readonly id: string; readonly index: number; readonly count: number };
}

export interface NativePlaybackSnapshot {
  readonly type: "snapshot";
  readonly queueVersion: 1;
  readonly queueId: string | null;
  readonly index: number;
  readonly count: number;
  readonly context: string | null;
  readonly position: number;
  readonly duration: number;
  readonly rate: number;
  readonly playing: boolean;
  readonly waiting: boolean;
  readonly sleepRemaining: number;
  readonly needsAdvance: boolean;
  readonly ended: boolean;
  readonly error: string | null;
  readonly completed: readonly { readonly serial: number; readonly context: string }[];
}

export interface NativeWidgetSnapshot {
  readonly serverURL: string;
  readonly items: readonly {
    readonly label: string;
    readonly slug: string;
    readonly progress: number;
    readonly coverURL: string;
  }[];
}

/** A state event the native engine reports back so the web UI + read-along track
 *  it (position drives the karaoke wipe; ended advances the chapter; next/prev
 *  are lock-screen track buttons the web's queue must service). */
export type NativeAudioEvent = NativePlaybackSnapshot | ({
    readonly type: "time";
    readonly position: number;
    readonly duration: number;
    readonly sleepRemaining?: number;
  }
  | { readonly type: "durationchange"; readonly duration: number }
  | { readonly type: "playing" }
  | { readonly type: "paused" }
  | { readonly type: "ended" }
  | { readonly type: "waiting" }
  | { readonly type: "canplay" }
  | {
    readonly type: "network";
    readonly net: "wifi" | "cell" | "none";
  }
  | { readonly type: "next" }
  | { readonly type: "prev" }
  | { readonly type: "error"; readonly message: string }
  | {
    readonly type: "cacheProgress";
    readonly hash: string;
    readonly ok: boolean;
  }) & { readonly queueId?: string; readonly index?: number };
