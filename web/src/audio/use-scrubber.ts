import { useCallback, useState } from "react";

/** Scrubber drag state shared by every playback slider. While the thumb is held
 *  the slider (and its elapsed label) follow a LOCAL value; the engine is sought
 *  once, on commit. Seeking on every `onChange` issued a stream of native/web
 *  seeks per drag, each re-buffering and snapping the thumb back under the
 *  finger as late time events arrived. Keyboard steps commit immediately (MUI
 *  fires `onChangeCommitted` per key press). */
export function useScrubber(
  currentTime: number,
  seek: (sec: number) => void,
): {
  value: number;
  onChange: (event: Event, value: number | number[]) => void;
  onChangeCommitted: (
    event: React.SyntheticEvent | Event,
    value: number | number[],
  ) => void;
} {
  const [dragValue, setDragValue] = useState<number | null>(null);
  const onChange = useCallback((_e: Event, v: number | number[]) => {
    setDragValue(Array.isArray(v) ? (v[0] ?? 0) : v);
  }, []);
  const onChangeCommitted = useCallback(
    (_e: React.SyntheticEvent | Event, v: number | number[]) => {
      setDragValue(null);
      seek(Array.isArray(v) ? (v[0] ?? 0) : v);
    },
    [seek],
  );
  return { value: dragValue ?? currentTime, onChange, onChangeCommitted };
}
