// The live WebSocket: the server pushes content, tree, setting, library and
// audio changes, and announces its app-bundle version on every connect.

import { BUNDLED, REMOTE } from "@/apiBase.ts";
import { connectionLost, connectionReady } from "@/connectionStore.ts";
import { dispatchLibraryUpdate, setLiveSocketConnected } from "@/liveSocket.ts";
import { runOtaCheck } from "@/otaUpdater.ts";
import { setPwaBackendConnected } from "@/pwa.ts";
import { noteServerReachable } from "@/serverReachability.ts";
import { serverGate } from "@/server-gate.ts";
import { needsSignIn } from "@/session.domain.ts";
import { sessionSocketProtocols } from "@/session-token.ts";
import { checkSession, noteSessionRequired, sessionState } from "@/session.ts";
import { emitServerSettingPush } from "@/syncBackends.ts";
import { flushSyncQueue } from "@/syncQueue.ts";
import { dispatchChapterReady } from "@/syncStore.ts";
import type { WsMessage } from "@/types/protocol.domain";
import { webSocketUrl } from "@/webSocketUrl.ts";
import type { LiveUpdateHandlers } from "./sync.service.ts";

/** The server ended the socket because its session ended. */
const SESSION_ENDED = 4401;

/** Open the page's one socket and keep it open, reconnecting with backoff,
 *  until the returned function is called. */
export function openLiveUpdates(
  { onContentUpdate, onTreeUpdate }: LiveUpdateHandlers,
): () => void {
  let stopped = false;
  let activeSocket: WebSocket | null = null;
  let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;

  const connect = (): void => {
    // Signed out: the server would refuse the socket. Signing in connects again.
    if (stopped || needsSignIn(sessionState.get())) return;

    // The native shell runs from lvsync://localhost, so its WebSocket must use
    // the backend selected by selectRemote(). Browser/PWA stays same-origin.
    const url = webSocketUrl(BUNDLED, REMOTE, window.location);
    const protocols = sessionSocketProtocols(url);
    const ws = protocols.length > 0 ? new WebSocket(url, protocols) : new WebSocket(url);
    activeSocket = ws;

    ws.onopen = () => {
      if (stopped || activeSocket !== ws) return;
      // Resets the reconnect counter, flashes the green banner if an outage was
      // surfaced, and probes /version for a redeploy (see connectionStore).
      connectionReady();
      noteServerReachable();
      serverGate.expectAnswer(Date.now());
      // Deliver writes made while the server was away before catch-up reads
      // compare against it.
      void flushSyncQueue();
      setLiveSocketConnected(true);
      // App-bundle OTA is now SERVER-PUSHED: the server sends an `AppVersion`
      // message right after this connect (see below), so there's nothing to poll
      // here — a deploy = server restart = reconnect = fresh AppVersion push.
    };

    ws.onmessage = (event: MessageEvent<string>) => {
      if (stopped || activeSocket !== ws) return;
      try {
        // The audio worker pushes a lower-cased `chapter-ready` (not part of the
        // WsMessage union) when a chapter's audio finishes baking.
        const raw = JSON.parse(event.data) as
          & { type?: string }
          & Record<
            string,
            string
          >;
        if (raw.type === "chapter-ready") {
          dispatchChapterReady({
            book: raw["book"] ?? "",
            rendition: raw["rendition"] ?? "",
            lang: raw["lang"] ?? "",
            path: raw["path"] ?? "",
          });
          return;
        }
        const msg = raw as unknown as WsMessage;
        if (msg.type === "AppVersion") {
          // SERVER PUSH: the server announces its current app-bundle version on
          // connect (and a deploy = restart = reconnect = a fresh push). TS
          // probes /app-dist, putFromUrl + activate, then reloads silently.
          // Off the native shell runOtaCheck is a no-op.
          void runOtaCheck();
        } else if (msg.type === "ContentUpdate") {
          onContentUpdate(
            msg.path,
            msg.lang,
            msg.file_type,
            msg.content,
          );
        } else if (msg.type === "TreeUpdate") {
          onTreeUpdate(msg.tree);
        } else if (msg.type === "SettingUpdate") {
          // Live cross-device settings push: feed the value to any mirrored
          // store subscribed on this key (it re-reconciles). The client also
          // sees the echo of its OWN PUT here — that's a no-op (remote == local).
          emitServerSettingPush(msg.key, msg.value);
        } else if (msg.type === "LibraryUpdate") {
          dispatchLibraryUpdate(msg.revision);
        }
      } catch (e) {
        console.error("Failed to parse WebSocket message:", e);
      }
    };

    ws.onclose = (event) => {
      // Cleanup closes the socket too. Do not turn that intentional close into
      // a new reconnect loop, and ignore events from a superseded socket.
      if (stopped || activeSocket !== ws) return;
      activeSocket = null;
      setLiveSocketConnected(false);
      if (event.code === SESSION_ENDED) noteSessionRequired();
      if (needsSignIn(sessionState.get())) {
        // Not an outage: nothing to retry or to warn about.
        setPwaBackendConnected(false);
        return;
      }
      // A refused handshake looks like any other failure from here.
      if (sessionState.get().status === "signed-in") void checkSession();
      // Raises the warning past the failure threshold and hands back the
      // exponential-backoff delay to wait before retrying.
      reconnectTimeout = setTimeout(() => {
        reconnectTimeout = null;
        connect();
      }, connectionLost());
    };

    ws.onerror = (error) => {
      if (stopped || activeSocket !== ws) return;
      console.error("WebSocket error:", error);
      ws.close();
    };
  };

  // A new offline event invalidates evidence from an older socket, even if
  // WebKit has not delivered its eventual close notification yet.
  const onOffline = (): void => {
    setPwaBackendConnected(false);
    setLiveSocketConnected(false);
  };
  window.addEventListener("offline", onOffline);
  const stopFollowingSession = sessionState.subscribe(() => {
    if (needsSignIn(sessionState.get())) activeSocket?.close();
    else if (activeSocket === null && reconnectTimeout === null) connect();
  });
  connect();

  return () => {
    stopped = true;
    stopFollowingSession();
    window.removeEventListener("offline", onOffline);
    setPwaBackendConnected(false);
    setLiveSocketConnected(false);
    if (reconnectTimeout !== null) {
      clearTimeout(reconnectTimeout);
      reconnectTimeout = null;
    }
    if (activeSocket !== null) {
      // Detach close handling before the intentional shutdown. WebKit may
      // deliver close asynchronously, after a StrictMode remount has opened a
      // replacement socket.
      activeSocket.onclose = null;
      activeSocket.close();
      activeSocket = null;
    }
  };
}
