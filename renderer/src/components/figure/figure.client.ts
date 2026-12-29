/// <reference lib="dom" />

/** Diagrams already bring their own viewer. Leave the original image in the flow. */
export function enhance(figure: HTMLElement): () => void {
  const image = figure.querySelector<HTMLImageElement>(":scope > [data-slot=body] > p > img");
  if (!image) return () => {};
  const doc = image.ownerDocument;
  const open = doc.createElement("button");
  open.type = "button";
  open.dataset["chrome"] = "";
  open.dataset["enlarge"] = "";
  open.setAttribute("aria-label", figure.dataset["open"] + " · " + image.alt);
  const mark = doc.createElement("span");
  mark.textContent = "⤢";
  open.append(mark);
  image.after(open);
  const dialog = doc.createElement("dialog");
  dialog.dataset["chrome"] = "";
  dialog.dataset["imageViewer"] = "";
  dialog.setAttribute("aria-label", image.alt);
  const close = doc.createElement("button");
  close.type = "button";
  close.textContent = figure.dataset["close"]!;
  close.onclick = () => dialog.close();
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
  dialog.onclose = () => dialog.remove();
  open.onclick = () => {
    const full = image.cloneNode(false);
    dialog.replaceChildren(close, full);
    figure.append(dialog);
    dialog.showModal();
  };
  return () => {
    if (dialog.open) dialog.close();
    dialog.remove();
    open.remove();
  };
}
