/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import type { Reading } from "../../catalog/scope.domain.ts";
import { format, type Results } from "./results.domain.ts";

export function enhance(root: HTMLElement): () => void {
  const view = root.ownerDocument.defaultView!;
  const items: Results["items"] = JSON.parse(root.dataset["props"]!);
  const cells = [...root.querySelectorAll("dd")];
  const initial = cells.map(cell => cell.textContent);
  const live = root.lastElementChild!;
  let timer: number | undefined;
  const update = (event: Event) => {
    const now = (event as CustomEvent<Reading>).detail;
    let changed = false;
    items.forEach((item, i) => {
      const cell = cells[i]!;
      const text = format(item, now.number(item.value), root.dataset["empty"]!);
      if (cell.textContent !== text) {
        cell.textContent = text;
        changed = true;
      }
    });
    if (!changed) return;
    view.clearTimeout(timer);
    timer = view.setTimeout(() => {
      live.textContent = items.map((item, i) => item.label + " " + cells[i]!.textContent).join(", ");
    }, 400);
  };
  root.addEventListener("reading", update);
  return () => {
    root.removeEventListener("reading", update);
    view.clearTimeout(timer);
    live.textContent = "";
    cells.forEach((cell, i) => { cell.textContent = initial[i]!; });
  };
}
