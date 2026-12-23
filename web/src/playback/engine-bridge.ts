import { useLayoutEffect, useMemo } from "react";
import {
  useAudioClock,
  useAudioPlayer,
  useAudioPreparation,
  useAudioReadAlong,
} from "@/audio/player";
import { enginePort } from "./engine-port.ts";

/** Publishes the engine's committed state. Render it once, directly under
 *  `AudioPlayerProvider` and before the app.
 *
 *  A layout effect, so atom readers update before the paint that shows the same
 *  change to code still reading the engine's contexts. */
export function PlaybackEngineBridge(): null {
  const player = useAudioPlayer();
  const readAlong = useAudioReadAlong();
  const preparation = useAudioPreparation();
  const time = useAudioClock();
  const clock = useMemo(() => ({ get: time.getSnapshot, subscribe: time.subscribe }), [time]);

  useLayoutEffect(() => {
    enginePort.publish({ player, readAlong, preparation, clock });
  }, [player, readAlong, preparation, clock]);
  useLayoutEffect(() => () => enginePort.detach(), []);
  return null;
}
