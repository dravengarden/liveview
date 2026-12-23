import { useLayoutEffect } from "react";
import { enginePort, type PublishedEngine } from "./engine-port.ts";

/** Publishes the engine's committed state. `AudioPlayerProvider` renders it once,
 *  before the app.
 *
 *  A layout effect, so atom readers update before the paint of the commit that
 *  changed the state. */
export function PlaybackEngineBridge(
  { player, readAlong, preparation, clock }: PublishedEngine,
): null {
  useLayoutEffect(() => {
    enginePort.publish({ player, readAlong, preparation, clock });
  }, [player, readAlong, preparation, clock]);
  useLayoutEffect(() => () => enginePort.detach(), []);
  return null;
}
