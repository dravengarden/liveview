// LiveView's connection / version banner policy: the singleton (probing
// "/api/version") that the socket and service-worker code reports into.
//
// The live-reload WebSocket (web/src/hooks/useWebSocket.ts) drives the reconnect
// side; the version side is probed after each reconnect and on foreground
// (web/src/hooks/useAutoUpdate.ts). The banner itself is rendered through the
// Connection service (app/connection.live.ts).

import { createConnectionStore } from "./app/connection-store.ts";
import { applyReaderUpdate } from "./pwa-update.ts";
import { setPwaBackendConnected } from "./pwa.ts";

export const connectionStore = createConnectionStore({
  versionUrl: "/api/version",
  applyUpdate: applyReaderUpdate,
  // Offline-first reconnect policy (design §6): be CONSERVATIVE about surfacing
  // an outage — a few dropped frames recover silently — and never hammer the
  // server on a long outage. Show the offline state only after ~4 consecutive
  // failed (re)connect cycles; cap the exponential backoff at 60s (retries stay
  // unbounded). Because the reader is fully usable offline, an outage only needs
  // a calm warning, not an alarm.
  reconnectBannerThreshold: 4,
  reconnectBackoffMaxMs: 60_000,
  // Offline is a normal mode, not an error: say so once, briefly, then get out
  // of the way of reading. Recovery flashes "reconnected".
  outageNoticeMs: 5_000,
});

// Bound re-exports — same named bindings the rest of liveview imports today, so
// useWebSocket / useAutoUpdate are untouched.
export const connectionReady = (): void => {
  setPwaBackendConnected(true);
  connectionStore.connectionReady();
};
export const connectionLost = (): number => {
  setPwaBackendConnected(false);
  return connectionStore.connectionLost();
};
export const watchForegroundVersion = (): () => void =>
  connectionStore.watchForegroundVersion();
