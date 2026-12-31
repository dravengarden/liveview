// The native app's session token, in memory only: the Keychain keeps it (see
// native-session.ts). A browser has none; its cookie is out of reach of scripts.
//
// A module of its own, without imports of the network layer or of Effect (so no
// `Redacted`), because the replica worker holds a copy too.

import { createSignal } from "./_store/signal.ts";
import { isPrivateRoute } from "./session.domain.ts";

let token: string | null = null;
let origin: string | null = null;
const changed = createSignal();

export const onSessionToken = changed.subscribe;

/** The token and the one origin it may be sent to. */
export function sessionToken(): { token: string; origin: string } | null {
  return token !== null && origin !== null ? { token, origin } : null;
}

export function setSessionToken(next: string | null, nextOrigin: string | null = origin): void {
  if (token === next && origin === nextOrigin) return;
  token = next;
  origin = nextOrigin;
  changed.emit();
}

/** The credential for a request, or nothing: other origins never see it. */
export function sessionHeaders(url: string): Record<string, string> & { Authorization: string } | undefined {
  if (token === null || origin === null || !isPrivateRoute(url)) return undefined;
  if (new URL(url).origin !== origin) return undefined;
  // A browser preflight carries header names but omits their values.
  return {
    Authorization: `Bearer ${token}`,
    [`x-lv-${token.slice(0, 16).toLowerCase()}`]: "1",
  };
}

/** What `new WebSocket` takes as protocols. It cannot send headers. */
export function sessionSocketProtocols(url: string): string[] {
  return sessionHeaders(url.replace(/^ws/, "http")) ? ["liveview.v1", `lv-session.${token}`] : [];
}
