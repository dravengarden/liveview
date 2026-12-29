// Insert every block in order. For a short time far-away equations use
// their published TeX as accessible text. No block or anchor is replaced.
type Deferred = { source: Element; original: Node };
const queued = new WeakMap<Element, Deferred[]>();

export function stageBlocks(page: DocumentFragment): void {
  // Keep the opening viewport at its natural size. Long paragraphs fill it
  // sooner than short ones, especially on phones.
  const all = [...page.children];
  let start = 0;
  let chars = 0;
  const wide = window.innerWidth > 600;
  // CJK text occupies roughly twice the horizontal space per character.
  const columns = (node: Element): number => {
    const text = node.textContent ?? "";
    return text.length + (text.match(/[\u2e80-\u9fff\uac00-\ud7af\uff01-\uff60]/g)?.length ?? 0);
  };
  while (start < all.length && start < (wide ? 22 : 12) && chars < (wide ? 1600 : 550)) {
    const node = all[start++]!;
    chars += columns(node);
    for (const formula of node.querySelectorAll("[data-formula]")) {
      chars -= columns(formula);
    }
  }
  const rest = all.slice(start);
  for (let i = 0; i < rest.length; i += 8) {
    const block = page.ownerDocument.createElement("div");
    block.className = "lv-page";
    block.append(...rest.slice(i, i + 8));
    page.append(block);
    const entries: Deferred[] = [];
    for (const formula of block.querySelectorAll("span[data-formula]")) {
      if (formula.closest("[data-component]")) continue;
      const text = formula.querySelector("annotation")?.textContent;
      const original = formula.firstElementChild;
      if (!text || !original) continue;
      const source = page.ownerDocument.createElement("span");
      source.setAttribute("role", "math");
      source.className = "lv-equation";
      source.textContent = text;
      original.replaceWith(source);
      entries.push({ source, original });
    }
    block.setAttribute("data-paint", "");
    queued.set(block, entries);
  }
}

const painters = new WeakMap<Element, { reveal(target: Element): void; finish(): void }>();

export function painting(root: Element): boolean {
  return painters.has(root);
}

export function finishPainting(root: Element): void {
  painters.get(root)?.finish();
}

export function paintAround(root: Element, target: Element): void {
  painters.get(root)?.reveal(target);
}

export function paintChapter(
  root: HTMLElement,
  scroller: HTMLElement,
  compensate?: (before: number, after: number) => void,
  settled?: () => void,
): () => void {
  const blocks = [...root.children].filter((el): el is HTMLElement => el instanceof HTMLElement);
  const pending = new Set(blocks.filter((block) => queued.has(block)));
  if (!pending.size) return () => undefined;
  const show = (from: number, to: number): void => {
    for (const block of blocks.slice(Math.max(0, from), to)) {
      if (!pending.delete(block)) continue;
      for (const { source, original } of queued.get(block) ?? []) source.replaceWith(original);
      block.removeAttribute("data-paint");
      queued.delete(block);
    }
  };

  let frame = 0;
  let anchor: Element | undefined;
  let requested: Element | undefined;
  let wanted = 0;
  let previous = -1;
  const reveal = (target: Element): void => {
    const i = blocks.findIndex((block) => block.contains(target));
    if (i >= 0) show(i, i + 2);
    requested = target;
    anchor = undefined;
  };

  const focus = (event: Event): void => {
    if (event.target instanceof Element) reveal(event.target);
  };
  root.addEventListener("focusin", focus);
  // Skip entire groups above the viewport. Never probe a skipped subtree.
  const visible = (top: number): number => {
    for (const [i, block] of blocks.entries()) {
      const group = block.classList.contains("lv-page");
      if (block.getBoundingClientRect().bottom <= top) continue;
      if (pending.has(block)) show(i, i + 2);
      for (const child of group ? block.children : [block]) {
        const rect = child.getBoundingClientRect();
        if (rect.height && rect.bottom > top) {
          anchor = child;
          wanted = rect.top;
          return i;
        }
      }
    }
    return blocks.length;
  };

  const advance = (all = false): void => {
    if (!painters.has(root) || !root.isConnected) return;
    // A shorter group can clamp scrollTop even without a compensation
    // write. Account for that change from before the group is exposed.
    const before = scroller.scrollTop;
    if (requested || !anchor || previous !== before) {
      anchor = undefined;
      const box = scroller.getBoundingClientRect();
      const dest = requested?.getBoundingClientRect();
      if (dest && dest.bottom > box.top && dest.top < box.bottom) {
        anchor = requested;
        requested = undefined;
        wanted = dest.top;
      } else {
        const i = visible(box.top);
        show(i, i + 2);
      }
    }
    // Retain the original offset across frames instead of accumulating
    // scrollTop rounding errors as groups above the reader settle.
    const next = pending.values().next().value;
    if (all) show(0, blocks.length);
    else if (next) {
      const index = blocks.indexOf(next);
      show(index, index + 1);
    }
    if (anchor) {
      const delta = anchor.getBoundingClientRect().top - wanted;
      if (Math.abs(delta) >= 0.5) {
        scroller.scrollTop = Math.round(scroller.scrollTop + delta);
      }
    }
    previous = scroller.scrollTop;
    if (before !== previous) compensate?.(before, previous);
    if (!pending.size) {
      painters.delete(root);
      settled?.();
    }
  };
  const print = (): void => advance(true);
  painters.set(root, { reveal, finish: print });
  window.addEventListener("beforeprint", print);
  const tick = (): void => {
    advance();
    if (pending.size && root.isConnected) frame = requestAnimationFrame(tick);
  };
  // Scroll can arrive before the first background batch, including jumps
  // via the scrollbar and browser find. Resolve it before the next paint.
  const scroll = (): void => {
    if (pending.size && scroller.scrollTop !== previous) advance();
  };
  scroller.addEventListener("scroll", scroll, { passive: true });
  let timer: number | undefined;
  frame = requestAnimationFrame(() => { timer = window.setTimeout(tick, 0); });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    scroller.removeEventListener("scroll", scroll);
    root.removeEventListener("focusin", focus);
    painters.delete(root);
    window.removeEventListener("beforeprint", print);
  };
}
