/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import { announce, locate, type ReadingPlace } from "../contract/place.ts";

/** One route for button activation, narration, links and search. */
export function enhanceGuide(group: HTMLElement, root: ParentNode): () => void {
  const frame = group.querySelector<HTMLElement>(":scope > [data-slot=body]");
  const subject = frame?.querySelector<HTMLElement>('[data-kind="code"], [data-component="diagram@1"]');
  const id = subject?.dataset["block"];
  if (!frame || !subject || !id || !("getAttribute" in root)) return () => {};
  // SAFETY: announce takes the element on which the host mounted the document.
  const page = root as Element;
  const code = subject.dataset["kind"] === "code";
  const items = [...group.querySelectorAll<HTMLElement>(":scope > ol > li[data-focus]")];
  const buttons = items.map((item, index) => {
    const title = item.querySelector<HTMLElement>(":scope > [data-header]")!;
    const button = group.ownerDocument.createElement("button");
    button.type = "button";
    button.dataset["chrome"] = "";
    button.setAttribute("aria-label", title.textContent ?? "");
    button.setAttribute("aria-pressed", "false");
    button.onclick = () => announce(page, { block: item.dataset["block"]!, target: "block" });
    button.textContent = String(index + 1);
    title.prepend(button);
    return button;
  });
  let current = -1;
  let lit: Element[] = [];
  const select = (index: number) => {
    current = index;
    for (const node of lit) {
      if (node.getAttribute("data-on") === group.dataset["block"]) node.removeAttribute("data-on");
    }
    const item = items[index];
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === index)));
    const prefix = code ? "line:" : "node:";
    lit = item ? item.dataset["focus"]!.trim().split(/[\s,]+/).flatMap(key =>
      locate(page, id, key.startsWith(prefix) ? key : prefix + key)) : [];
    if (!code) subject.toggleAttribute("data-spotlight", lit.length > 0);
    for (const node of lit) node.setAttribute("data-on", group.dataset["block"]!);
  };
  const receive = (event: Event) => {
    const place = (event as CustomEvent<ReadingPlace | null>).detail;
    const node = place && locate(group, place.block)[0];
    select(node ? items.findIndex(item => item.contains(node)) : -1);
  };
  const resize = () => {
    group.toggleAttribute("data-pin", frame.getBoundingClientRect().height <= 300);
    if (current >= 0) select(current);
  };
  const observer = new group.ownerDocument.defaultView!.ResizeObserver(resize);
  observer.observe(frame);
  root.addEventListener("place", receive);
  return () => {
    observer.disconnect();
    root.removeEventListener("place", receive);
    select(-1);
    group.removeAttribute("data-pin");
    buttons.forEach(button => button.remove());
  };
}
