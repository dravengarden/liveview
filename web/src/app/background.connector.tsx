import { useAtomMount } from "@effect/atom-react";
import { libraryAudioSync } from "@/playback/playback.model.ts";
import {
  engineSession,
  liveReading,
  openBookPreload,
  readerSession,
  watchDeploys,
} from "@/reader/reader.model.ts";
import { pageStyleSession } from "@/settings/settings.model.ts";
import { watchForUpdates } from "@/sync/sync.model.ts";

/** The work that runs for as long as the app is open, whatever is on screen. It
 *  renders nothing, and none of it renders anything around it. Place it last, so
 *  that it starts once the surfaces it feeds are mounted. */
export function BackgroundConnector(): null {
  useAtomMount(readerSession);
  useAtomMount(engineSession);
  useAtomMount(pageStyleSession);
  useAtomMount(watchForUpdates);
  // The offline audio fill runs from the moment the app opens, not only while
  // the settings show it.
  useAtomMount(libraryAudioSync);
  useAtomMount(watchDeploys);
  useAtomMount(liveReading);
  useAtomMount(openBookPreload);
  return null;
}
