/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import type { Reading } from "../../catalog/scope.domain.ts";
import type { ReadingPlace } from "../../contract/place.ts";
import { plot, type Chart } from "./chart.domain.ts";

export function enhance(root: HTMLElement, page: ParentNode): () => void {
  const details = root.querySelector("details")!;
  const reveal = (event: Event) => {
    const place = (event as CustomEvent<ReadingPlace | null>).detail;
    if (place && place.block === root.dataset["block"] && place.target?.startsWith("row:")) details.open = true;
  };
  const stop = root.dataset["props"] ? follow(root, JSON.parse(root.dataset["props"])) : undefined;
  page.addEventListener("place", reveal);
  return () => {
    page.removeEventListener("place", reveal);
    details.open = false;
    stop?.();
  };
}

function follow(root: HTMLElement, config: Chart) {
  // The enclosing scope owns the controls and restores them on disposal.
  const original = [...root.children].map(child => child.hasAttribute("data-controls") ? child : child.cloneNode(true));
  const details = root.querySelector("details")!;
  const body = root.querySelector("tbody")!;
  const graph = root.querySelector<HTMLElement>("[data-plot]")!;
  const message = root.querySelector<HTMLElement>("[data-empty]")!;
  const paths = root.querySelectorAll("[data-path]");
  const shades = root.querySelectorAll("[data-shade]");
  const legend = root.querySelectorAll("strong");
  const ticks = graph.querySelector("[data-ticks]")!;
  const grid = graph.querySelector("[data-grid]")!;
  const caption = graph.querySelector("[data-marker-label]");
  const svg = graph.querySelector("svg")!;
  const levels = svg.querySelector("[data-levels]")!;
  const zero = root.querySelector("[data-zero]")!;
  const marker = root.querySelector("[data-marker]")!;
  // A static dataset keeps its identity across readings. Moving a reference
  // line over it need not touch the table, category labels or unchanged bars.
  let previous: ReturnType<Reading["rows"]> | undefined;
  let scale = "";
  const update = (event: Event) => {
    const reading = (event as CustomEvent<Reading>).detail;
    const rows = reading.rows(config.data!);
    const same = rows === previous;
    previous = rows;
    const m = plot(config, reading);
    marker.setAttribute("d", m.marker < 0 ? "" : "M" + m.marker + " 0V100");
    if (caption) {
      caption.setAttribute("x", Math.max(0, m.marker) + "%");
      caption.setAttribute("visibility", m.marker < 0 ? "hidden" : "visible");
      caption.setAttribute("text-anchor", m.marker < 33 ? "start" : m.marker > 67 ? "end" : "middle");
    }
    if (same && config.type === "bar" && scale === m.scale) return;
    scale = m.scale;
    details.hidden = graph.hidden = m.empty;
    message.hidden = !m.empty;
    graph.setAttribute("aria-label", m.summary);
    grid.setAttribute("d", m.grid);
    zero.setAttribute("d", m.zero);
    svg.setAttribute("height", String(m.height));
    while (levels.children.length > m.levels.length) levels.lastElementChild!.remove();
    m.levels.forEach(({ at, text }, i) => {
      let label = levels.children[i];
      if (!label) {
        label = root.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "text");
        label.setAttribute("x", "-8");
        label.setAttribute("dy", ".35em");
        label.setAttribute("text-anchor", "end");
        levels.append(label);
      }
      label.setAttribute("y", String(at));
      if (label.textContent !== text) label.textContent = text;
    });
    m.series.forEach(({ path, shade, value }, i) => {
      paths[i]!.setAttribute("d", path);
      shades[i]!.setAttribute("d", shade);
      if (legend[i]) legend[i].textContent = value;
    });
    while (ticks.children.length > m.ticks.length) ticks.lastElementChild!.remove();
    m.ticks.forEach(({ at, text, minor }, i) => {
      const tick = ticks.children[i] ?? ticks.appendChild(root.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "text"));
      tick.setAttribute("x", at + "%");
      tick.setAttribute("y", String(m.height + 21));
      tick.setAttribute("text-anchor", at === 0 ? "start" : at === 100 ? "end" : "middle");
      tick.toggleAttribute("data-minor", minor);
      tick.textContent = text;
    });
    if (same) return;
    while (body.rows.length > m.table.length) body.deleteRow(-1);
    m.table.forEach((row, i) => {
      const tr = body.rows[i] ?? body.insertRow();
      if (!tr.dataset["target"]) tr.dataset["target"] = "row:" + (i + 1);
      row.forEach((value, j) => {
        const cell = tr.cells[j] ?? tr.insertCell();
        if (cell.textContent !== value) cell.textContent = value;
      });
    });
  };
  root.addEventListener("reading", update);
  return () => {
    root.removeEventListener("reading", update);
    root.replaceChildren(...original);
  };
}
