/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Optional reader behaviour. All words come from the published figure.
const labelsFor = (figure: HTMLElement) => {
  const label = (key: string): string => figure.dataset[key] ?? "";
  return {
    open: label("open"), close: label("close"), zoomIn: label("zoomin"), zoomOut: label("zoomout"),
    fit: label("fit"), rotate: label("rotate"), copy: label("copy"), copied: label("copied"), notCopied: label("notcopied"),
  };
};

const MAX_SCALE = 6;
const ICONS = {
  open: "M9 3H3v6M15 21h6v-6M3 3l7 7M21 21l-7-7", close: "M6 6l12 12M18 6L6 18", zoomIn: "M12 5v14M5 12h14", zoomOut: "M5 12h14",
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5", rotate: "M20 11a8 8 0 1 0-2.3 6M20 5v6h-6", copy: "M9 9h11v11H9zM5 15H4V4h11v1",
} as const;

function makeButton(doc: Document, name: keyof typeof ICONS, label: string, act: () => void): HTMLButtonElement {
  const element = doc.createElement("button");
  element.type = "button";
  element.setAttribute("aria-label", label);
  element.title = label;
  element.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
  element.addEventListener("click", act);
  return element;
}

/** False where neither way is allowed, as in a frame without the clipboard permission. */
async function copyText(text: string, inside: HTMLElement): Promise<boolean> {
  const doc = inside.ownerDocument;
  try {
    if (!doc.defaultView) return false;
    await doc.defaultView.navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = doc.createElement("textarea");
    field.value = text;
    field.className = "dg-alt";
    // Inside the modal dialog: nothing outside it can hold the selection.
    inside.append(field);
    field.select();
    try {
      return doc.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
    }
  }
}

function openViewer(figure: HTMLElement, opener: HTMLElement, closed: () => void): () => void {
  const doc = figure.ownerDocument;
  const button = makeButton.bind(null, doc);
  const text = labelsFor(figure);
  const drawn = [...figure.querySelectorAll<SVGSVGElement>(".dg-stage > svg")];
  const shown = drawn.find((svg) => doc.defaultView?.getComputedStyle(svg).display !== "none");
  if (!shown) return () => {};
  // SAFETY: cloning an SVG preserves its element type.
  const svg = shown.cloneNode(true) as SVGSVGElement;

  const dialog = doc.createElement("dialog");
  dialog.className = "dg-dialog";
  dialog.dataset["chrome"] = "";
  dialog.setAttribute("aria-label", text.open);
  const view = doc.createElement("div");
  view.className = "dg-viewport";
  view.tabIndex = 0;
  view.append(svg);
  const width = shown.viewBox.baseVal.width;
  const height = shown.viewBox.baseVal.height;
  let [scale, x, y, turned] = [1, 0, 0, false];

  const paint = (): void => {
    svg.style.transform = `translate(${x}px,${y}px) scale(${scale})${turned ? ` translate(${height}px,0) rotate(90deg)` : ""}`;
  };
  const place = ({ whole }: { readonly whole: boolean }): void => {
    const [w, h] = turned ? [height, width] : [width, height];
    const [roomX, roomY] = [view.clientWidth - 32, view.clientHeight - 104];
    const all = Math.min(roomX / w, roomY / h);
    // A long diagram opens readable at its start, not as a sliver of the whole.
    scale = Math.min(2, whole ? all : Math.max(all, Math.min(0.85, Math.max(roomX / w, roomY / h))));
    // Turned clockwise, the drawing starts at its right end.
    const spare = view.clientWidth - w * scale;
    x = spare < 32 && turned ? spare - 16 : Math.max(16, spare / 2);
    y = Math.max(16, (view.clientHeight - 72 - h * scale) / 2);
    paint();
  };
  const fit = (): void => place({ whole: true });
  const zoom = (factor: number, cx = view.clientWidth / 2, cy = view.clientHeight / 2): void => {
    const next = Math.min(MAX_SCALE, Math.max(0.1, scale * factor));
    x = cx - ((cx - x) * next) / scale;
    y = cy - ((cy - y) * next) / scale;
    scale = next;
    paint();
  };
  const rotate = (): void => {
    turned = !turned;
    place({ whole: false });
  };

  const pointers = new Map<number, readonly [number, number]>();
  view.addEventListener("pointerdown", (event) => {
    view.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
  });
  view.addEventListener("pointermove", (event) => {
    const before = pointers.get(event.pointerId);
    if (!before) return;
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const was = Math.hypot(before[0] - other[0], before[1] - other[1]);
      const now = Math.hypot(event.clientX - other[0], event.clientY - other[1]);
      if (was > 0) zoom(now / was, (event.clientX + other[0]) / 2, (event.clientY + other[1]) / 2);
      x += (event.clientX - before[0]) / 2;
      y += (event.clientY - before[1]) / 2;
    } else {
      x += event.clientX - before[0];
      y += event.clientY - before[1];
    }
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    paint();
  });
  for (const type of ["pointerup", "pointercancel"] as const) {
    view.addEventListener(type, (event) => pointers.delete(event.pointerId));
  }
  view.addEventListener("dblclick", (event) => zoom(1.8, event.clientX, event.clientY));
  view.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) zoom(Math.exp(-event.deltaY / 200), event.clientX, event.clientY);
    else {
      x -= event.deltaX;
      y -= event.deltaY;
      paint();
    }
  }, { passive: false });
  view.addEventListener("keydown", (event) => {
    const move = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[event.key];
    if (move) {
      x += move[0]!;
      y += move[1]!;
      paint();
    } else if (event.key === "+" || event.key === "=") zoom(1.25);
    else if (event.key === "-") zoom(0.8);
    else if (event.key === "0") fit();
    else if (event.key === "r") rotate();
    else return;
    event.preventDefault();
  });

  const copy = button("copy", text.copy, () => {
    void copyText(figure.querySelector(".dg-code")?.textContent ?? "", dialog).then((copied) => {
      const label = copied ? text.copied : text.notCopied;
      copy.setAttribute("aria-label", label);
      copy.title = label;
      copy.dataset["result"] = copied ? "done" : "failed";
      copy.focus();
    });
  });
  const bar = doc.createElement("div");
  bar.className = "dg-bar";
  bar.append(button("zoomOut", text.zoomOut, () => zoom(0.8)), button("zoomIn", text.zoomIn, () => zoom(1.25)), button("fit", text.fit, fit), button("rotate", text.rotate, rotate), copy, button("close", text.close, () => dialog.close()));
  dialog.append(view, bar);
  const resized = new ResizeObserver(() => place({ whole: false }));
  const dispose = (): void => {
    resized.disconnect();
    dialog.remove();
  };
  dialog.addEventListener("close", () => {
    if (!dialog.parentNode) return;
    dispose();
    closed();
    opener.focus();
  });
  figure.append(dialog);
  dialog.showModal();
  place({ whole: false });
  resized.observe(view);
  view.focus();
  return dispose;
}

/** Attach once per diagram@1 root. The host owns the returned cleanup. */
export function enhanceDiagram(figure: HTMLElement): () => void {
  const foot = figure.querySelector(".dg-foot");
  if (!figure.matches('[data-component="diagram@1"]') || !foot || foot.querySelector(".dg-open")) return () => {};
  let dispose: (() => void) | undefined;
  const open = makeButton(figure.ownerDocument, "open", labelsFor(figure).open, () => {
    dispose?.();
    dispose = openViewer(figure, open, () => { dispose = undefined; });
  });
  open.className = "dg-open";
  open.dataset["chrome"] = "";
  foot.append(open);
  return () => {
    dispose?.();
    open.remove();
  };
}
