// The figures of a rendered chapter: images, mermaid diagrams and standalone
// SVGs, sized for the column and collected into one lightbox gallery.

import { remoteUrl } from "@/apiBase.ts";
import { type Edition, storedFile } from "@/replica/mod.ts";
import { replicaUsable } from "@/replica/policy.ts";
import { elementsLackSession, sessionBlobUrl } from "@/session-media.ts";
import { chapterImage, type ChapterImage, type Figure } from "./article.domain.ts";

// Open a figure (diagram / image) on a real TAP, not a naive `click`. A figure
// lives inside scrollable content — the page scrolls vertically and wide
// diagrams scroll horizontally — and a browser `click` fires even when the
// finger was actually scrolling, so the lightbox popped open by accident. This
// is the mobile-standard touch-slop model (Flutter's kTouchSlop = 18px,
// empirically tuned up from 8; iOS does the same): it counts as a tap only while
// net finger travel stays within the slop AND the press is brief. Any larger
// move — or a browser-issued `pointercancel` when scrolling takes the pointer
// over — cancels the tap. Returns a cleanup.
const FIGURE_TAP_SLOP_PX = 18;
const FIGURE_TAP_MAX_MS = 700;
function onTapToOpen(el: HTMLElement, open: () => void): () => void {
  let sx = 0;
  let sy = 0;
  let t0 = 0;
  let candidate = false;
  const moved = (e: PointerEvent): number =>
    Math.hypot(e.clientX - sx, e.clientY - sy);
  const down = (e: PointerEvent): void => {
    sx = e.clientX;
    sy = e.clientY;
    t0 = e.timeStamp;
    candidate = true;
  };
  const move = (e: PointerEvent): void => {
    if (candidate && moved(e) > FIGURE_TAP_SLOP_PX) candidate = false;
  };
  const up = (e: PointerEvent): void => {
    if (
      candidate && e.timeStamp - t0 <= FIGURE_TAP_MAX_MS &&
      moved(e) <= FIGURE_TAP_SLOP_PX
    ) {
      open();
    }
    candidate = false;
  };
  const cancel = (): void => {
    candidate = false;
  };
  el.addEventListener("pointerdown", down);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", cancel);
  return () => {
    el.removeEventListener("pointerdown", down);
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", cancel);
  };
}

// Diagrams (mermaid + standalone SVG) join the same lightbox gallery. They
// aren't <img>, so the click opens a lightbox entry backed by the SVG
// serialized to a data: URL — the lightbox's <img> + zoom/pan code then
// works unchanged. The SVG is snapshotted with an explicit white background
// so the enlarged view matches the in-page plate (the backdrop is dark).
// `.lv-svg-figure` is tagged here on genuine standalone SVGs only (skip
// KaTeX math and octicons), so the CSS plate also lands only on those.
function svgToDataUrl(svg: SVGSVGElement, isMermaid: boolean): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  if (!clone.getAttribute("xmlns")) {
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  }
  // Mermaid/book SVGs are sized with width="100%" + a CSS max-width. An
  // <img> is a replaced element with no containing block to resolve "100%"
  // against, so it falls back to the SVG default 300×150 — the diagram
  // shrinks to an unreadable thumbnail in the lightbox. Pin explicit pixel
  // dimensions from the viewBox (the diagram's own coordinate space), or
  // the rendered box if there's no viewBox, so the data: URL carries a real
  // intrinsic size; drop the inline max-width that would otherwise cap it.
  const vb = svg.viewBox.baseVal;
  let w = vb.width;
  let h = vb.height;
  if (!w || !h) {
    const rect = svg.getBoundingClientRect();
    w = rect.width;
    h = rect.height;
  }
  if (w && h) {
    clone.setAttribute("width", String(Math.round(w)));
    clone.setAttribute("height", String(Math.round(h)));
    clone.style.maxWidth = "none";
    // Drop the in-page inline sizing (a `calc(... * var(--lv-chart-scale))`
    // width): the snapshot is an isolated <img> document with no :root to
    // resolve that var, so let the pinned viewBox px attributes govern.
    clone.style.width = "";
    clone.style.height = "";
  }
  // Fixed-colour figures (book SVGs) get a white backing — the lightbox
  // inverts it to a dark plate in dark mode. A mermaid SVG is theme-native
  // (re-rendered per mode), so leave it transparent and let the lightbox's
  // mode-matched plate show through instead of being inverted back to light.
  clone.style.backgroundColor = isMermaid ? "transparent" : "#ffffff";
  // Mermaid bakes each node box's width from its label measured IN-PAGE with
  // `font-family: var(--lv-reading-font), …` (the head of MERMAID_FONT_FAMILY).
  // A serialized standalone SVG shown via <img> is an ISOLATED document with
  // no :root to read that custom property from, so var() falls through to the
  // next named family — a different font whose (esp. mixed CJK+Latin) metrics
  // run wider than the baked box, so labels CLIP in the lightbox (the page
  // render is fine). Substitute the var's resolved value into the snapshot so
  // it uses the exact font stack the boxes were sized with. Do this on the
  // clone DOM BEFORE serializing: the resolved stack contains quoted family
  // names, and replacing the already-serialized XML would inject raw quotes
  // into style attributes, producing a broken image in iOS WKWebView.
  const readingFont = getComputedStyle(document.documentElement)
    .getPropertyValue("--lv-reading-font")
    .trim();
  if (readingFont) {
    const replaceFont = (value: string): string =>
      value.replaceAll("var(--lv-reading-font)", readingFont);
    for (const node of [clone, ...clone.querySelectorAll("*")]) {
      for (const attr of [...node.attributes]) {
        if (attr.value.includes("var(--lv-reading-font)")) {
          node.setAttribute(attr.name, replaceFont(attr.value));
        }
      }
    }
    for (const style of clone.querySelectorAll("style")) {
      if (style.textContent?.includes("var(--lv-reading-font)")) {
        style.textContent = replaceFont(style.textContent);
      }
    }
  }
  const xml = new XMLSerializer().serializeToString(clone);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
}

/** The base width in px of a diagram in the column, or null when it has none.
 *  Reads layout only. Lets a diagram FIT the column whenever its text stays at
 *  least readable (≈9px on screen), and only falls back to horizontal scroll
 *  when fitting would shrink text below that floor. So most diagrams just fit
 *  (no scrollbar); only genuinely-huge ones (a wide sequence diagram, a
 *  sprawling SVG) scroll — and tap-to-zoom covers any fine detail. A lower floor
 *  than the QA target (11) is deliberate: scrolling-too-eagerly is worse UX than
 *  slightly-small-but-tappable inline text. */
const MIN_INLINE_FONT_PX = 9;
function inlineWidth(svg: SVGSVGElement, body: HTMLElement): number | null {
  const vbw = svg.viewBox.baseVal.width ||
    svg.getBoundingClientRect().width;
  if (!vbw) return null;
  let minFont = Infinity;
  svg
    .querySelectorAll<HTMLElement>("text, .nodeLabel, .edgeLabel")
    .forEach((t) => {
      if (!(t.textContent ?? "").trim()) return;
      const fs = Number.parseFloat(getComputedStyle(t).fontSize);
      if (fs && fs < minFont) minFont = fs;
    });
  if (!Number.isFinite(minFont)) minFont = 14;
  // Subtract the diagram plate's padding (0.5rem each side) + a little
  // slack, so a diagram sized to "fit the column" actually fits INSIDE the
  // scroll wrapper rather than overflowing by the padding and scrolling for
  // no reason.
  const col = Math.max(120, (body.clientWidth || vbw) - 24);
  return Math.round(
    Math.min(vbw, Math.max(col, (vbw * MIN_INLINE_FONT_PX) / minFont)),
  );
}

/** The images of one chapter that the page loads itself: from this device, or with the
 *  app's session. They belong to the chapter's text rather than to one run of
 *  `wireFigures`, which happens again while they load or are on the page. */
export interface ChapterImages {
  /** Whether the image is loaded, or being loaded, from here. */
  readonly has: (img: HTMLImageElement) => boolean;
  /** Take the image over. False when the element can load it as well. */
  readonly show: (img: HTMLImageElement, image: ChapterImage) => boolean;
  /** The text is gone from the page. */
  readonly dispose: () => void;
}

export function createChapterImages(edition?: Edition): ChapterImages {
  const shown = new Set<HTMLImageElement>();
  const blobs: string[] = [];
  let disposed = false;
  /** Null when only the element's own request is left. */
  const load = async ({ path, url }: ChapterImage): Promise<string | null> => {
    const stored = await storedFile(path, edition);
    if (stored) return URL.createObjectURL(stored);
    return elementsLackSession() ? await sessionBlobUrl(url) : null;
  };
  return {
    has: (img) => shown.has(img),
    show: (img, image) => {
      if (!elementsLackSession() && !replicaUsable()) return false;
      shown.add(img);
      img.removeAttribute("src");
      const ask = (): void => {
        img.src = remoteUrl(image.url) + image.fragment;
      };
      void load(image).then((loaded) => {
        if (loaded === null) return ask();
        if (disposed) return URL.revokeObjectURL(loaded);
        blobs.push(loaded);
        img.src = loaded + image.fragment;
        // As without a session: the browser shows the image as missing.
      }).catch(ask);
      return true;
    },
    dispose: () => {
      disposed = true;
      for (const blob of blobs) URL.revokeObjectURL(blob);
      blobs.length = 0;
      shown.clear();
    },
  };
}

/** Make every (non-linked) doc image and diagram a zoomable, tappable target and
 *  collect them into an ordered gallery for the lightbox. The open listener is
 *  bound to a wrapper element directly, NOT delegated from the container: iOS
 *  Safari only dispatches `click` on elements that are themselves interactive (a
 *  `cursor: zoom-in` rule is not enough), so container-level delegation silently
 *  no-ops on iPhone/iPad. The wrapper also anchors the magnifier affordance
 *  badge. Idempotent: run it again after diagrams render or the column resizes. */
export function wireFigures(
  body: HTMLElement,
  currentPath: string | null,
  images: ChapterImages,
  open: (index: number) => void,
): { gallery: readonly Figure[]; dispose: () => void } {
  const imgs = [...body.querySelectorAll<HTMLImageElement>("img")].filter(
    (img) =>
      !img.closest("a") && !img.classList.contains("emoji") &&
      !img.closest("g-emoji"),
  );
  const gallery: Figure[] = [];
  const cleanups: (() => void)[] = [];
  imgs.forEach((img) => {
    const image = images.has(img)
      ? null
      : chapterImage(currentPath, img.getAttribute("src") ?? "");
    const idx = gallery.length;
    if (images.has(img) || (image && images.show(img, image))) {
      // The address is known once the file is here.
      gallery.push({
        get src() {
          return img.currentSrc || img.src;
        },
        alt: img.alt,
      });
    } else {
      if (image) img.src = remoteUrl(image.url) + image.fragment;
      gallery.push({ src: img.currentSrc || img.src, alt: img.alt });
    }
    let wrap = img.parentElement;
    if (
      !(wrap instanceof HTMLElement) ||
      !wrap.classList.contains("lv-zoom-wrap")
    ) {
      const span = document.createElement("span");
      span.className = "lv-zoom-wrap";
      img.replaceWith(span);
      span.appendChild(img);
      const badge = document.createElement("span");
      badge.className = "lv-zoom-badge";
      badge.setAttribute("aria-hidden", "true");
      span.appendChild(badge);
      wrap = span;
    }
    const target = wrap;
    // Tap, not click — so scrolling the page over an image doesn't open the
    // lightbox by accident (same touch-slop recognizer as diagrams).
    cleanups.push(onTapToOpen(target, () => open(idx)));
  });

  const diagrams: HTMLElement[] = [
    ...body.querySelectorAll<HTMLElement>(".mermaid"),
    ...[...body.querySelectorAll<SVGSVGElement>("svg")]
      .filter(
        (svg) =>
          !svg.closest(".mermaid") &&
          !svg.classList.contains("octicon") &&
          !svg.closest(".katex") &&
          !svg.closest("a"),
      )
      .map((svg) => {
        svg.classList.add("lv-svg-figure");
        return svg as unknown as HTMLElement;
      }),
  ];
  // Three passes: measure every diagram, then size them all, then snapshot them.
  // Each write invalidates the layout of the whole chapter, so measuring after
  // one costs a full layout per diagram (~100 ms each in a long chapter).
  const measured = diagrams.flatMap((el) => {
    const svg = el.tagName.toLowerCase() === "svg"
      ? (el as unknown as SVGSVGElement)
      : el.querySelector("svg");
    return svg ? [{ el, svg, width: inlineWidth(svg, body) }] : [];
  });
  for (const { el, svg, width } of measured) {
    if (width === null) continue;
    if (!el.parentElement?.classList.contains("lv-diagram-scroll")) {
      const wrap = document.createElement("div");
      wrap.className = "lv-diagram-scroll";
      el.parentElement?.insertBefore(wrap, el);
      wrap.appendChild(el);
    }
    // `width` is the base (font-default) width that keeps the smallest
    // label ≈9px. Scale it by the live font factor so a larger reading font
    // enlarges the whole diagram — overflowing into the .lv-diagram-scroll
    // wrapper's horizontal scroll — instead of being normalized back. The
    // var updates on a font change with no re-render (see the observer).
    svg.style.width = `calc(${width}px * var(--lv-chart-scale, 1))`;
    svg.style.maxWidth = "none";
    svg.style.height = "auto";
  }
  for (const { el, svg } of measured) {
    const idx = gallery.length;
    // Mermaid is theme-native (re-rendered per mode); a standalone book SVG
    // (.lv-svg-figure) has fixed baked-in colours. The lightbox must invert the
    // latter in dark mode but NOT the former, so tag the entry `themed`.
    const isMermaid = el.classList.contains("mermaid") ||
      svg.closest(".mermaid") !== null;
    gallery.push({
      src: svgToDataUrl(svg, isMermaid),
      alt: "",
      themed: isMermaid,
    });
    el.style.cursor = "zoom-in";
    // Open on a real TAP, not a naive `click` (which fires even after the
    // finger scrolled the page or panned a wide diagram → the lightbox popped
    // open by accident). See `onTapToOpen` — Flutter/iOS touch-slop model.
    cleanups.push(onTapToOpen(el, () => open(idx)));
  }

  return {
    gallery,
    dispose: () => {
      for (const c of cleanups) c();
    },
  };
}
