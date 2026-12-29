// Books whose whole audio the reader wants on this device at once, on mobile data
// too. The others wait for Wi-Fi beyond the next chapters.

import { downloadPolicy } from "@/signals.ts";

const KEY = "lv.offline.mobileBooks";

function allowed(): readonly string[] {
  try {
    const books: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "[]");
    return Array.isArray(books) ? books.filter((slug) => typeof slug === "string") : [];
  } catch {
    // Unreadable: the reader is asked again.
    return [];
  }
}

export const mobileDataAllowed = (book: string): boolean => allowed().includes(book);

export function allowMobileData(book: string): void {
  if (mobileDataAllowed(book)) return;
  globalThis.localStorage?.setItem(KEY, JSON.stringify([...allowed(), book]));
  downloadPolicy.emit();
}
