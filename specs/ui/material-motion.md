---
type: spec
status: current
description: Identity, theme-native diagrams and scroll-safe materials across reader surfaces.
---

# Materials and motion

See the [static materials decision](../decisions/adr-0011-scroll-safe-static-materials.md) for the rendering trade-off.

### req-mm0001: Identity tokens

Use `web/src/brand.ts` as the reader identity and radius token authority; do not fork logo geometry or palette values inside reader components. Reader activity is `#f5b940`.

Non-normative implementation note: website CSS and generated artwork currently use an amber variant (`#f0a51f` in light, `#f5bd48` in dark); this is not a claim of byte-identical palettes.

### req-mm0002: Scroll-safe surfaces

Scrolling shelf content and fixed chrome overlapping it must not use backdrop filters, CSS filters or blend modes. Use static fills, opaque chrome, and a static high-opacity wash on compact shelf backdrop artwork. Defer offscreen artwork decode with lazy image loading; avoid per-card paint containment and ripple work during pans.

- Verified-by: `test:web/src/scrollMaterials.test.ts::scrolling shelf surfaces avoid live backdrop filters`
- Verified-by: `test:web/src/scrollMaterials.test.ts::search highlighting stays a flat tint`

### req-mm0003: Theme surfaces

Publish the resolved page color and navigation foreground/background from the active theme. The Markdown column shares the page canvas; the Contents rail uses the current theme. Code text and syntax tokens meet 4.5:1 contrast in every reader theme.

- Verified-by: `test:web/src/scrollMaterials.test.ts::scrolling shelf surfaces avoid live backdrop filters`
- Verified-by: `test:web/src/codeTheme.test.ts::code text and syntax tokens meet 4.5:1 contrast in every reader theme`

### req-mm0004: Theme-native Mermaid

Render Mermaid with the active light/dark scheme and retain its source for re-rendering on a scheme change; do not image-invert theme-native diagrams, including in the lightbox. Repair unreadable labels where solid fills permit reliable contrast; leave already readable colors and ambiguous backgrounds alone.

A diagram that Mermaid rejects shows its source in the diagram's place, and MUST NOT cost the other diagrams of the chapter their drawing, zoom or label repair.

- Verified-by: `test:web/src/reader/mermaid-contrast.test.ts::Mermaid labels repair light-on-light semantic nodes`
- Verified-by: `test:web/src/reader/mermaid-contrast.test.ts::Mermaid labels preserve colours that already have enough contrast`
- Verified-by: `test:web/src/reader/mermaid-contrast.test.ts::Mermaid labels do not guess across gradients or translucent fills`
- Verified-by: `test:web/src/reader/enrich.test.ts::a diagram that Mermaid rejects shows its source and costs the others nothing`

### req-mm0005: Spatial Contents

On mobile the full-height Contents rail translates the reader surface, including its dock and status strip. Hide overlapping fixed status-bar material when the drawer owns that edge; use the drawer surface for the root background. Avoid inherited style invalidation in moving content.

- Verified-by: `test:web/src/scrollMaterials.test.ts::scrolling shelf surfaces avoid live backdrop filters`

### req-mm0006: Responsive touch inputs

Touch text inputs stay at least 16 CSS pixels to avoid iOS focus zoom; a non-input Select display continues to follow app font scale.

- Verified-by: `test:web/src/scrollMaterials.test.ts::focusing a text field never triggers the iOS page zoom`

### req-mm0007: Motion and background work

Unrelated audio clocks must not re-render scrolling reader content; do not enqueue unchanged scroll-to-top state or use scroll-linked reader animations. Where available, persist progress at scroll end. Preserve responsive scrolling, transitions and sheets during background work.

A value that changes while content scrolls, such as playback or download progress, must not create a CSS rule: WebKit restyles the whole document for a new one. Paint a chapter's text before drawing its diagrams, and measure every diagram before resizing the first.

- Verified-by: `test:web/src/scrollMaterials.test.ts::scrolling shelf surfaces avoid live backdrop filters`
- Verified-by: `test:web/src/reader/enrich.test.ts::a chapter's text is painted before its diagrams are drawn`
- Verified-by: `test:web/src/reader/figures.test.ts::every diagram is measured before the first one is resized`
