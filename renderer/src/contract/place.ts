/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import type { BlockRecord } from "./blocks.domain.ts";

export interface ReadingPlace {
  readonly block: string;
  readonly target: string;
}

function find(root: Element, id: string): Element | null {
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) return null;
  return root.getAttribute("data-block") === id ? root : root.querySelector(`[data-block="${id}"]`);
}

function visible(node: Element): boolean {
  const view = node.ownerDocument.defaultView;
  for (let at: Element | null = node; at; at = at.parentElement) {
    if (at.hasAttribute("hidden")) return false;
    if (at.localName === "details" && !at.hasAttribute("open") && node !== at &&
      !at.querySelector(":scope > summary")?.contains(node)) return false;
    const style = view?.getComputedStyle(at);
    if (style?.display === "none" || style?.visibility === "hidden") return false;
  }
  return true;
}

function tableParts(block: Element, key: string, headerRows?: number): Element[] {
  const table = block.querySelector("table");
  if (!table) return [];
  const row = /^row:([1-9]\d*)$/.exec(key);
  const column = /^col:([1-9]\d*)$/.exec(key);
  const cell = /^cell:([1-9]\d*),([1-9]\d*)$/.exec(key);
  if (column) return [...table.rows].flatMap(r => [...r.cells].slice(Number(column[1]) - 1, Number(column[1])));
  const offset = headerRows ?? table.tHead?.rows.length ?? 0;
  const selected = table.rows[offset + Number(row?.[1] ?? cell?.[1]) - 1];
  if (!selected) return [];
  if (row) return [selected];
  const part = selected.cells[Number(cell?.[2]) - 1];
  return part ? [part] : [];
}

/** Resolve anew after every change of layout or component state. */
export function locate(root: Element, record: string | BlockRecord, target = "block"): readonly Element[] {
  const block = find(root, typeof record === "string" ? record : record.id);
  if (!block || !visible(block)) return [];
  if (target === "block" || block.closest("[data-changed]")) return [block];
  const kind = block.getAttribute("data-kind");
  if (kind === "table") return tableParts(block, target, typeof record === "string" ? undefined : record.headerRows).filter(visible);
  const parts = [...block.querySelectorAll("[data-target]")].filter(node =>
    node.closest("[data-block]") === block && !node.closest("[data-chrome]"));
  if (kind === "code") {
    const range = /^line:([1-9]\d*)(?:-([1-9]\d*))?$/.exec(target);
    if (!range) return [];
    const first = Number(range[1]);
    const last = Number(range[2] ?? first);
    if (last < first || last > parts.length) return [];
    const selected = parts.slice(first - 1, last);
    return selected.every((part, i) => part.getAttribute("data-target") === `line:${first + i}`)
      ? selected.filter(visible) : [];
  }
  return parts.filter(node => node.getAttribute("data-target") === target && visible(node));
}

/** Open the enclosing folds before listeners reveal the requested part. */
export function announce(root: Element, place: ReadingPlace | null): void {
  const view = root.ownerDocument.defaultView;
  if (!view) return;
  const block = place && find(root, place.block);
  if (place && !block) return;
  let at = block;
  while (at) {
    if (at.localName === "details") at.setAttribute("open", "");
    if (at === root) break;
    at = at.parentElement;
  }
  root.dispatchEvent(new view.CustomEvent("place", { detail: place }));
}
