# Changelog

## 0.1.0

First release of the TypeScript renderer. The block contract is version 4.

- Publish GFM footnotes with localised navigation, repeated references, block content and narration offsets.
- Select styles by page and variant, omit editor locations and compact HTML data attributes on request.
- Recognize plain code labels and SSH daemon configuration fences. Support host-supplied captions.
- Publish deterministic HTML or a typed tree with a title, outline, file resources and diagnostics. Render Markdown, tables, images and a checked subset of HTML and SVG.
- Identify blocks by their canonical text. Preserve heading fragments and expose targets for table cells, formula positions, code lines and diagram parts. Table records include the header row count.
- Typeset math with KaTeX and MathML. Colour registered code languages at publication, preserve exact source text and leave other languages plain. The theme numbers lines with CSS counters.
- Render responsive Mermaid diagrams with embedded drawing rules and an optional full-screen viewer.
- Add a versioned component catalog, checked props, slots and a test helper. Include callouts, folds, tabs, steps, walkthroughs, figures, annotated listings, exploration controls, results and SVG charts.
- Offer optional base and theme styles, CSS variants for host designs, offline font resources and a single reader script with copy, keyboard navigation, live calculations and cleanup. Hosts own persisted values.
- Ship a JSON-lines worker and eight example documents with their expected block records. The archive includes production notices and a licence. A file inventory and SHA-256 checksums accompany it.
