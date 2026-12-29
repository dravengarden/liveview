// Sign-in through the native app: the system's browser session, and the Keychain
// that keeps the token. Apps built before sign-in have neither.

import { askHostSession } from "./native-host.ts";
import { SIGN_IN_LIFETIME_MS } from "./session.domain.ts";

export { hostSessionAvailable } from "./native-host.ts";

/** The Keychain answers at once; a host that does not must not hold the start. */
const KEYCHAIN_MS = 1_500;

/** The stored token. Also names the server that native downloads and playback may
 *  send it to; call it again when the route changes. */
export async function readHostSession(origin: string): Promise<string | null> {
  const answer = await askHostSession("read", { origin }, KEYCHAIN_MS);
  const token = answer?.["token"];
  return typeof token === "string" && token !== "" ? token : null;
}

export async function storeHostSession(token: string, origin: string): Promise<boolean> {
  return (await askHostSession("store", { token, origin }, KEYCHAIN_MS))?.["ok"] === true;
}

export function clearHostSession(): void {
  void askHostSession("clear", {}, KEYCHAIN_MS);
}

/** Open `url` in the system's browser session and wait for the address that it
 *  hands back. */
export async function hostSignIn(url: string): Promise<string> {
  const answer = await askHostSession("signIn", { url }, SIGN_IN_LIFETIME_MS);
  const callback = answer?.["callback"];
  if (typeof callback === "string") return callback;
  return answer?.["cancelled"] === true ? "cancelled" : "unavailable";
}
