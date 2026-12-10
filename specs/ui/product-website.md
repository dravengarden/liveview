---
type: spec
status: current
description: Standalone site, localized presentation, generated artwork and repository verification entry points.
---

# Product website and verification surfaces

The static `website/` is a product presentation, separate from the reader runtime. The site generator, checker, simulator bridge packaging and examples have separate verification responsibilities.

### req-pw0001: Standalone presentation

Keep the website deployable as static HTML, CSS, JavaScript and local assets. Include description, social metadata, a skip link, main-content landmark, unique IDs, valid local assets and fragment targets, and nonempty robots.txt.

- Verified-by: `check:website-check`

### req-pw0002: Localized preferences

Offer system/light/dark and English/Chinese choices, persist them in localStorage and update language, theme and pressed states. Translate keyed text and supported attributes, and select artwork from the resolved chosen theme rather than OS preference alone.

### req-pw0003: Copyable quick start

Copy runnable quick-start commands only; omit nodes marked `data-copy-exclude`.

### req-pw0004: Generated artwork

Use deterministic, abstract SVG artwork from `tools/website-art.ts`, not real-library screenshots. The checked-in hero, mobile and pipeline scenes in both themes must match generator output and appear in the site and both README editions. The website checker rejects raster product images (except the touch icon) and README references to retired screenshots.

- Verified-by: `check:website-check`

### req-pw0005: Shared brand assets

The website brand mark and touch icon match the corresponding canonical web assets byte-for-byte. The two README language editions link to each other.

- Verified-by: `check:website-check`

### req-pw0006: Build and tool gates

Use the pinned development shell and Bun. The web build stages the app bundle and runs the bundle budget checker. The complete `just verify` gate includes website and spec checks, formatting/lint/type checks, dependency checks, Rust/native/web and Python timing tests, build, native metadata and plugin validation.

### req-pw0007: Simulator bridge package

The repository plugin manifest name, marketplace source path, skill file and executable bridge script must pass `just plugin-check`. This packaging check does not establish simulator runtime behavior.

- Verified-by: `check:plugin-check`

### req-pw0008: Example coverage

Keep example content as runnable reader fixtures: Markdown formatting, code/syntax, GFM, Mermaid, nested paths, language editions and interactive content. These are demonstration and manual coverage inputs, not a claimed automated end-to-end suite.
