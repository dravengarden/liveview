/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import type { ReadingPlace } from "../../contract/place.ts";

/** Add only the controls. The same panel roots serve the static, live and printed page. */
export function enhance(group: HTMLElement, root: ParentNode): () => void {
  const doc = group.ownerDocument;
  const panels = [...group.querySelectorAll<HTMLElement>(":scope > [data-slot] > [data-panel]")];
  if (panels.length < 2) return () => {};
  const list = doc.createElement("div");
  list.setAttribute("role", "tablist");
  list.setAttribute("aria-label", group.dataset["tabs"]!);
  list.dataset["chrome"] = "";
  const buttons = panels.map((panel, i) => {
    const button = doc.createElement("button");
    let id = "tab-" + panel.dataset["block"];
    while (doc.getElementById(id) || doc.getElementById(id + "-panel")) id += "-";
    button.id = id;
    button.type = "button";
    button.setAttribute("role", "tab");
    button.textContent = panel.firstElementChild!.textContent;
    panel.id = id + "-panel";
    panel.tabIndex = 0;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", id);
    button.setAttribute("aria-controls", panel.id);
    button.onclick = () => select(i);
    button.onkeydown = e => {
      const n = panels.length;
      const next = e.key === "ArrowLeft" ? (i + n - 1) % n : e.key === "ArrowRight" ? (i + 1) % n :
        e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
      if (next < 0) return;
      e.preventDefault();
      select(next);
      buttons[next]!.focus({ preventScroll: true });
      buttons[next]!.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    list.append(button);
    return button;
  });
  function select(index: number) {
    buttons.forEach((button, i) => {
      button.tabIndex = i === index ? 0 : -1;
      button.setAttribute("aria-selected", String(i === index));
      panels[i]!.toggleAttribute("data-inactive", i !== index);
    });
  }
  const reveal = (event: Event) => {
    const place = (event as CustomEvent<ReadingPlace | null>).detail;
    if (!place || !/^[\w.-]+$/.test(place.block)) return;
    const node = group.querySelector('[data-block="' + place.block + '"]');
    const index = node ? panels.findIndex(panel => panel.contains(node)) : -1;
    if (index >= 0) select(index);
  };
  group.prepend(list);
  select(0);
  root.addEventListener("place", reveal);
  return () => {
    root.removeEventListener("place", reveal);
    list.remove();
    for (const panel of panels) {
      for (const attr of ["id", "role", "aria-labelledby", "tabindex", "data-inactive"]) panel.removeAttribute(attr);
    }
  };
}
