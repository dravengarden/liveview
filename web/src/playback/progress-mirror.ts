import { useCallback, useEffect, useRef } from "react";
import { useAudioTime } from "./audio-time.ts";

/** Minimum spacing between shelf-progress writes during continuous playback.
 *  The progress store debounces its server push (800 ms after writes settle), so
 *  writing on every ~4 Hz clock tick kept resetting that debounce and nothing
 *  was ever saved while audio kept playing. */
const PROGRESS_SAVE_INTERVAL_MS = 5000;

/** Mirrors playback position into the shared progress store (the same store as
 *  text reading, so the shelf card shows an audio %). The only subscriber to the
 *  fast clock on this page besides the transport: it renders nothing. Writes are
 *  throttled, and the latest fraction is flushed on pause, chapter change, and
 *  unmount so a stopped session still lands its final position. */
export function PlaybackProgressMirror(
  { path, playing, onSaveScroll }: {
    readonly path: string;
    readonly playing: boolean;
    readonly onSaveScroll: (path: string, ratio: number) => void;
  },
): null {
  const { currentTime, duration } = useAudioTime();
  const latestRef = useRef<{ path: string; ratio: number } | null>(null);
  const savedAtRef = useRef<{ path: string; at: number } | null>(null);

  useEffect(() => {
    if (duration <= 0) return;
    const ratio = Math.min(1, currentTime / duration);
    latestRef.current = { path, ratio };
    const now = Date.now();
    const saved = savedAtRef.current;
    if (
      saved && saved.path === path && now - saved.at < PROGRESS_SAVE_INTERVAL_MS
    ) {
      return;
    }
    savedAtRef.current = { path, at: now };
    onSaveScroll(path, ratio);
  }, [currentTime, duration, path, onSaveScroll]);

  const flush = useCallback(() => {
    const latest = latestRef.current;
    if (!latest) return;
    savedAtRef.current = { path: latest.path, at: Date.now() };
    onSaveScroll(latest.path, latest.ratio);
  }, [onSaveScroll]);

  useEffect(() => {
    if (!playing) flush();
  }, [playing, flush]);
  // Cleanup runs on chapter change (before the new chapter's first write) and
  // on unmount, so the previous chapter's last fraction is never dropped.
  useEffect(() => flush, [path, flush]);
  return null;
}
