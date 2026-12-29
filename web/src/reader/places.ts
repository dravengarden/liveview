import { announce, locate } from "liveview-renderer/contract";
import { paintAround } from "./paint.ts";

/** Tell enclosing components before asking which part is now visible. */
export function revealBlock(root: Element, child: Element): Element | undefined {
  const block = child.closest("[data-block]")?.getAttribute("data-block");
  if (!block) return undefined;
  const target = child.closest("[data-target]")?.getAttribute("data-target") ?? "block";
  paintAround(root, child);
  announce(root, { block, target });
  return locate(root, block, target)[0] ?? locate(root, block)[0];
}

export function destination(root: HTMLElement, id: string): Element | null {
  if (!id) return root;
  const named = root.ownerDocument.getElementById(id);
  const child = named && root.contains(named) ? named : blocks(root).find((node) => node.dataset["block"] === id);
  if (!child) return null;
  const part = revealBlock(root, child);
  return child.id === id ? child : part ?? child;
}

function blocks(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("[data-block]")];
}

/** The scroll share is still the server and older clients' representation.
 *  A newer share from another device supersedes the local anchor. */
export function remember(root: HTMLElement, scroller: HTMLElement, key: string, share: number): void {
  const all = blocks(root);
  const top = scroller.getBoundingClientRect().top;
  let at = -1;
  let offset = 0;
  for (const [i, block] of all.entries()) {
    const rect = block.getBoundingClientRect();
    if (!rect.height) continue;
    if (rect.top > top && at >= 0) break;
    at = i;
    offset = top - rect.top;
    if (offset < 0) break;
  }
  if (at < 0) return;
  const ids = all.map((node) => node.dataset["block"]);
  try {
    localStorage.setItem(key, JSON.stringify({ ids, at, offset, share }));
  } catch {
    // Quota or private browsing. The scroll share still works.
  }
}

export function restorePlace(root: HTMLElement, scroller: HTMLElement, key: string, share: number): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!saved || !Array.isArray(saved.ids) || !Number.isInteger(saved.at) ||
      !Number.isFinite(saved.offset) || Math.abs(saved.share - share) > 0.000001) return false;
    const present = new Set(blocks(root).map((node) => node.dataset["block"]));
    for (let distance = 0; distance < saved.ids.length; distance++) {
      for (const index of [saved.at - distance, saved.at + distance]) {
        const id = saved.ids[index];
        if (typeof id !== "string" || !present.has(id)) continue;
        const target = destination(root, id);
        if (!target) continue;
        const delta = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        scroller.scrollTop = Math.round(scroller.scrollTop + delta + (distance === 0 ? saved.offset : 0));
        return true;
      }
    }
  } catch {
    // An invalid previous position has the same fallback as a missing block.
  }
  return false;
}

/** Search static text too. A panel can be hidden until its hit is announced. */
export function searchBlocks(root: HTMLElement, query: string): Element | undefined {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return undefined;
  const matches = blocks(root).filter((node) => node.textContent?.toLocaleLowerCase().includes(needle));
  const first = matches[0];
  if (!first) return undefined;
  const deepest = matches.find((node, i) => !node.contains(matches[i + 1] ?? null));
  return revealBlock(root, deepest ?? first);
}
