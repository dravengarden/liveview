// The third-party passes over a rendered chapter: copy buttons and
// highlight.js, mermaid diagrams, KaTeX math. Each library loads on demand, only
// when the chapter needs it.

import { ensureScript, ensureStyle, publicAsset } from "@/ensureAsset";
import { adaptMermaidLabelContrast } from "./mermaid-contrast.ts";

declare global {
  interface Window {
    hljs?: {
      highlightElement: (el: Element) => void;
    };
    mermaid?: {
      initialize: (config: Record<string, unknown>) => void;
      run: (config: { nodes: ArrayLike<Element> }) => Promise<void>;
      /** Present only after the vendored ELK layout loader registers itself. */
      registerLayoutLoaders?: (loaders: unknown) => void;
    };
    /** Default export of @mermaid-js/layout-elk, exposed by the vendored UMD. */
    "mermaid-layout-elk"?: unknown;
    katex?: {
      renderToString: (
        tex: string,
        options: { displayMode: boolean; throwOnError: boolean },
      ) => string;
    };
  }
}

// Font stack for mermaid SVG labels. Why: mermaid's built-in default is
// "trebuchet ms", which has NO CJK glyphs — Chinese/Japanese labels render as
// tofu. We start from the reader's selected reading font (--lv-reading-font,
// which already chains a Noto SC face when a preset is loaded) and append
// platform CJK fallbacks so labels stay legible even before any @fontsource
// face is lazily fetched. var() resolves inside inline SVG in all evergreen
// browsers, so the font also tracks live font-preset changes.
const MERMAID_FONT_FAMILY =
  'var(--lv-reading-font), "Noto Sans SC", "PingFang SC", ' +
  '"Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

// Mermaid renders with its NATIVE theme for the active page mode — "default"
// (light) on Light/Sepia, "dark" on Dark/Night — so a diagram is designed for
// the page it sits on, not a `filter: invert()` approximation of it. The page's
// color scheme is read from documentElement's `data-color-scheme` (set by
// settings/page-style.ts); a live theme toggle re-renders every diagram from its stashed
// source (see the re-render effect + `data-mermaid-src`). Book SVGs (raster /
// fixed-colour standalone `.lv-svg-figure`) CAN'T re-render, so they sit on a
// static light plate in dark mode (markdown.css) — only mermaid goes native.
function isDarkScheme(): boolean {
  return document.documentElement.dataset["colorScheme"] === "dark";
}

/** Copy the read-along block anchors (`data-blk` numbered by the highlight, and
 *  `data-sourcepos` stamped by the server) from one element to its replacement,
 *  so a re-rendered diagram block stays findable by the in-place highlight. */
function carryReadAnchors(from: HTMLElement, to: HTMLElement): void {
  for (const attr of ["data-blk", "data-sourcepos"]) {
    const v = from.getAttribute(attr);
    if (v !== null) to.setAttribute(attr, v);
  }
}

/** Prose base font px — the app-wide font-size setting's default (scale 1). The
 *  diagram font scale is measured relative to this. */
const BASE_FONT_PX = 16;

/** The reader's live root font size in px (== the prose base; the app-wide
 *  font-size setting is applied as the root <html> font-size). */
function rootFontPx(): number {
  const v = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(v) && v > 0 ? v : BASE_FONT_PX;
}

/** How much bigger the reading font is than the default — the factor the diagram
 *  (and so its text) scales by, so a chart tracks the font-size setting like the
 *  prose does. Applied as a CSS var on the rendered SVG width, NOT baked into
 *  mermaid: mermaid normalizes any baked size back out (it sizes the diagram so
 *  its smallest label is a fixed ~9px on screen — see the sizing pass below — and
 *  a bigger baked font just grows the geometry that pass then shrinks back), so
 *  baking is a no-op. Scaling the FINAL width is what actually enlarges it. */
function chartScale(): number {
  return rootFontPx() / BASE_FONT_PX;
}

function mermaidConfig(isDark: boolean): Record<string, unknown> {
  return {
    theme: isDark ? "dark" : "default",
    startOnLoad: false,
    // drawDiagrams shows the source instead of Mermaid's error graphic.
    suppressErrorRendering: true,
    fontFamily: MERMAID_FONT_FAMILY,
    // A CONSTANT base size: the font-size setting is applied by scaling the
    // rendered SVG width (--lv-chart-scale), not by re-baking mermaid (which
    // normalizes a baked size back out — see chartScale). Constant base ⇒ the
    // scale stays linear and font changes need no mermaid re-layout.
    fontSize: BASE_FONT_PX,
    // htmlLabels (foreignObject + browser CSS) is what makes labels AUTO-WRAP —
    // incl. CJK, which has no spaces and so can't wrap via the SVG-tspan path.
    // It's the v11 flowchart default, but set explicitly + globally (the
    // flowchart-level flag is deprecated since 11.12.3) so authors can write
    // plain labels and rely on wrappingWidth instead of hand-inserting <br/>.
    htmlLabels: true,
    markdownAutoWrap: true,
    flowchart: {
      useMaxWidth: true,
      // The wrap width (px) for auto-wrapped labels. 220 fills the ~358px mobile
      // column without pushing multi-node (LR) rows past it. Verified headless:
      // a plain CJK label wraps to fill this, fewer/fuller lines than hand-broken.
      wrappingWidth: 220,
      nodeSpacing: 55,
      rankSpacing: 60,
      padding: 12,
      // Subgraph titles default to 0 margin, so the title sits ON TOP of the first
      // node (the "一·科学发现的方法" title clipped into "01"). A bottom margin
      // clears the title from the first node; top pads it inside the cluster. Fixes
      // every book's subgraphs at the renderer — authors write nothing extra.
      subGraphTitleMargin: { top: 6, bottom: 16 },
      curve: "basis",
    },
    sequence: { useMaxWidth: true, wrap: true },
  };
}

/** The diagram as its author wrote it, where Mermaid cannot draw it. The element
 *  keeps its stashed source, so a theme change tries again. */
function showSource(div: HTMLElement): void {
  const code = document.createElement("code");
  code.textContent = div.dataset["mermaidSrc"] ?? "";
  const pre = document.createElement("pre");
  pre.append(code);
  div.replaceChildren(pre);
}

let drawing: Promise<void> = Promise.resolve();
let latestDrawing = 0;

/** Draw `divs` from their stashed source, one by one: one that Mermaid rejects
 *  must not cost the others anything. A later call takes over, once the diagram
 *  under way is finished: two at a time would write into the same elements. */
function drawDiagrams(divs: readonly HTMLElement[]): Promise<void> {
  const mine = ++latestDrawing;
  drawing = drawing.then(async () => {
    for (const div of divs) {
      if (mine !== latestDrawing || !window.mermaid) return;
      if (!div.isConnected) continue;
      div.textContent = div.dataset["mermaidSrc"] ?? "";
      div.removeAttribute("data-processed");
      try {
        await window.mermaid.run({ nodes: [div] });
      } catch {
        // Not a diagram to Mermaid. Its source still tells the reader something.
        showSource(div);
      }
    }
  });
  return drawing;
}

/** Resolves once the browser has painted what the document shows now. */
const painted = (): Promise<void> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve));
  });

/** Enrich the chapter in `container`. `diagramsDrawn` runs once its mermaid
 *  diagrams exist: rendering is asynchronous, so they cannot be measured or
 *  opened before then. Interactive View fences are React portals and are never
 *  touched here. */
export function enrichArticle(container: HTMLElement, diagramsDrawn: () => void): void {
  // Code blocks: add the copy button immediately (needs no library), then
  // syntax-highlight ON DEMAND — load highlight.js only when the page has
  // code, not on every visit. Plain (unhighlighted) code is the graceful
  // fallback if it fails to load.
  const codeBlocks = container.querySelectorAll<HTMLElement>("pre code");
  if (codeBlocks.length > 0) {
    codeBlocks.forEach((block) => {
      const pre = block.parentElement;
      if (pre && !pre.querySelector(".copy-btn")) {
        const copyBtn = document.createElement("button");
        copyBtn.className = "copy-btn";
        copyBtn.textContent = "Copy";
        copyBtn.onclick = async () => {
          await navigator.clipboard.writeText(block.textContent ?? "");
          copyBtn.textContent = "Copied!";
          setTimeout(() => {
            copyBtn.textContent = "Copy";
          }, 2000);
        };
        pre.style.position = "relative";
        pre.appendChild(copyBtn);
      }
    });
    if ([...codeBlocks].some((b) => !b.dataset["highlighted"])) {
      void ensureScript(publicAsset("/highlight.min.js"))
        .then(() => {
          if (!container.isConnected) return;
          container.querySelectorAll<HTMLElement>("pre code")
            .forEach((block) => {
              if (window.hljs && !block.dataset["highlighted"]) {
                window.hljs.highlightElement(block);
                block.dataset["highlighted"] = "true";
              }
            });
        })
        .catch(() => {
          // highlight.js unavailable — leave code as plain text.
        });
    }
  }

  // Mermaid: the library is ~3 MB, so load it ON DEMAND — only when the
  // chapter actually has a diagram. Each block becomes a spinner placeholder
  // while the script downloads, then renders in the page's native mode (see
  // mermaidConfig); a theme toggle re-renders them via the effect below.
  const mermaidBlocks = container.querySelectorAll<HTMLElement>(
    'pre[lang="mermaid"], code.language-mermaid',
  );
  if (mermaidBlocks.length > 0) {
    const pending: { holder: HTMLElement; code: string }[] = [];
    mermaidBlocks.forEach((block) => {
      if (block.dataset["mermaid"]) return;
      const code = block.tagName === "CODE"
        ? block.textContent
        : block.querySelector("code")?.textContent;
      if (!code) return;
      block.dataset["mermaid"] = "true";
      const holder = document.createElement("div");
      holder.className = "lv-diagram-loading";
      // Carry the read-along anchors forward. The block is a top-level child of
      // .markdown-body, so the read-aloud highlight numbers it (data-blk) and
      // the server may stamp it (data-sourcepos); replacing the element drops
      // those, and the highlight then can't find the chart to focus it. Copy
      // them onto every replacement so the final .mermaid div stays anchorable.
      carryReadAnchors(block, holder);
      block.parentElement?.replaceChild(holder, block);
      pending.push({ holder, code });
    });
    if (pending.length > 0) {
      void ensureScript(publicAsset("/mermaid.min.js"))
        // Drawing lays the whole chapter out once per diagram. With the library
        // already loaded that would join the frame that shows the text.
        .then(painted)
        .then(() => {
          if (!window.mermaid || !container.isConnected) return;
          window.mermaid.initialize(mermaidConfig(isDarkScheme()));
          pending.forEach(({ holder, code }) => {
            const div = document.createElement("div");
            div.className = "mermaid";
            div.textContent = code;
            // Stash the source so a later theme toggle can re-render this
            // diagram in the other mode (mermaid replaces textContent with the
            // SVG, losing the source otherwise).
            div.dataset["mermaidSrc"] = code;
            carryReadAnchors(holder, div); // keep the chart anchorable (see above)
            holder.replaceWith(div);
          });
          // Re-wire the lightbox gallery once the SVGs exist (run() is async).
          const divs = [...container.querySelectorAll<HTMLElement>(
            ".mermaid:not([data-processed])",
          )];
          if (divs.length > 0) {
            void drawDiagrams(divs).then(() => {
              adaptMermaidLabelContrast(divs);
              diagramsDrawn();
            });
          }
        })
        .catch(() => {
          pending.forEach(({ holder }) => {
            holder.className = "lv-diagram-error";
          });
        });
    }
  }

  // KaTeX math (comrak emits <span data-math-style>…</span> + code.language-math).
  // Self-hosted + loaded ON DEMAND — only when the chapter has math. No CDN
  // (jsdelivr is slow/blocked behind the GFW + dead offline); assets live in
  // /katex/ (woff2 fonts resolve relative to the stylesheet).
  const mathEls = container.querySelectorAll<HTMLElement>(
    "[data-math-style]:not([data-katex-rendered]), code.language-math:not([data-katex-rendered])",
  );
  if (mathEls.length > 0) {
    void Promise.all([
      ensureScript(publicAsset("/katex/katex.min.js")),
      ensureStyle(publicAsset("/katex/katex.min.css")),
    ])
      .then(() => {
        if (!window.katex || !container.isConnected) return;
        container.querySelectorAll<HTMLElement>(
          "[data-math-style]:not([data-katex-rendered])",
        ).forEach((el) => {
          const tex = el.textContent ?? "";
          const displayMode = el.dataset["mathStyle"] === "display";
          try {
            el.innerHTML = window.katex!.renderToString(tex, {
              displayMode,
              throwOnError: false,
            });
            el.dataset["katexRendered"] = "true";
          } catch {
            // Keep original content on error
          }
        });
        // Also handle fenced code blocks with language "math".
        container.querySelectorAll<HTMLElement>(
          "code.language-math:not([data-katex-rendered])",
        ).forEach((el) => {
          const tex = el.textContent ?? "";
          const pre = el.parentElement;
          if (pre?.tagName === "PRE") {
            try {
              const div = document.createElement("div");
              div.className = "katex-display-block";
              div.innerHTML = window.katex!.renderToString(tex, {
                displayMode: true,
                throwOnError: false,
              });
              carryReadAnchors(pre, div); // keep the math block anchorable
              pre.replaceWith(div);
            } catch {
              // Keep original content on error
            }
          }
        });
      })
      .catch(() => {
        // KaTeX unavailable — leave the raw TeX source visible.
      });
  }
}

/** Two reactions to root-level changes, both watching documentElement:
 *
 *   • THEME light/dark MODE flip → re-render each diagram in mermaid's native
 *     theme for the new mode (not a CSS-invert approximation). A light↔light
 *     switch (classic↔sepia) leaves `data-color-scheme` unchanged → no
 *     re-render. Redraws from the stashed `data-mermaid-src`. Book SVGs can't
 *     re-render, so they keep the invert filter (markdown.css).
 *   • FONT-SIZE change → just update the `--lv-chart-scale` var; the sizing
 *     pass below renders each SVG width as `rendered * var(--lv-chart-scale)`,
 *     so the diagram (text included) grows with the reading font WITHOUT a
 *     mermaid re-layout. Cheap — no re-measure, no re-render.
 *
 *  The root's `style` also carries unrelated CSS vars (--lv-dock-max-h, … ) that
 *  churn often, so guard on the resolved scheme/px actually changing. */
export function followRootTheme(container: HTMLElement, diagramsDrawn: () => void): () => void {
  const root = document.documentElement;
  let lastScheme = root.dataset["colorScheme"];
  let lastFontPx = rootFontPx();
  root.style.setProperty("--lv-chart-scale", String(chartScale()));
  const obs = new MutationObserver(() => {
    const scheme = root.dataset["colorScheme"];
    const fontPx = rootFontPx();
    if (scheme === lastScheme && fontPx === lastFontPx) return;
    // Font change: rescale via the CSS var (re-setting it re-enters this
    // observer, but then nothing has changed → the guard above bails).
    if (fontPx !== lastFontPx) {
      lastFontPx = fontPx;
      root.style.setProperty("--lv-chart-scale", String(chartScale()));
    }
    if (scheme === lastScheme) return;
    lastScheme = scheme;
    if (!window.mermaid) return;
    const divs = [...container.querySelectorAll<HTMLElement>(
      ".mermaid[data-mermaid-src]",
    )];
    if (divs.length === 0) return;
    divs.forEach((div) => {
      div.textContent = div.dataset["mermaidSrc"] ?? "";
      div.removeAttribute("data-processed");
    });
    window.mermaid.initialize(mermaidConfig(isDarkScheme()));
    void drawDiagrams(divs).then(() => {
      adaptMermaidLabelContrast(divs);
      diagramsDrawn();
    });
  });
  obs.observe(root, {
    attributes: true,
    attributeFilter: ["data-color-scheme", "style"],
  });
  return () => obs.disconnect();
}
