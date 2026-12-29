// Files for elements that load by address. In the native app the page and the
// server have different origins, so an <img> or <iframe> has no way to show the
// session: its file is fetched and handed over as a blob. In a browser the cookie
// goes along by itself, and nothing here is used.

import { sessionToken } from "./session-token.ts";

export function elementsLackSession(): boolean {
  return sessionToken() !== null;
}

/** Fetch `url` with the session. The caller revokes the blob URL. */
export async function sessionBlobUrl(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} -> ${response.status}`);
  return URL.createObjectURL(await response.blob());
}
