---
type: living
status: current
description: Content classification, renderer-aligned validation, and production quality gate.
---
# Content checking

### req-ck0001: Shared file classification

Content classification MUST recognize Markdown, images (including SVG), PDF,
HTML, CSV/TSV, JSON/JSONC/JSON5, Excalidraw, LaTeX and Typst. The
`*.interactive-view.json` suffix takes priority over ordinary JSON.
See `src/shared.rs`. Markdown is rendered server-side; the other textual
formats are passed as source for reader-side handling. Classification does
not imply a dedicated validator for every format.

### req-ck0002: Markdown parser parity

Checker and renderer MUST share the Comrak options builder in
`src/content/renderer.rs` for Markdown extensions and parsing. The checker
must diagnose dangling/unused footnotes, broken references, missing relative
assets and stray emphasis or math delimiters without treating code examples
as prose. Rendered source positions support read-aloud alignment.

- Verified-by: `test:src/check/markdown.rs::dangling_footnote_flagged`
- Verified-by: `test:src/check/markdown.rs::footnote_in_code_span_ignored`
- Verified-by: `test:src/check/markdown.rs::broken_reference_link_flagged`
- Verified-by: `test:src/check/markdown.rs::missing_asset_flagged`
- Verified-by: `test:src/check/markdown.rs::emphasis_in_code_block_ignored`

### req-ck0003: Format-specific validation

The validator registry MUST check Markdown structure, math, Mermaid, inline
SVG and Interactive View fences; standalone Typst syntax, JSON, Excalidraw
and Interactive View have dedicated validators. HTML, CSV, LaTeX and binary
formats have no standalone validator in this registry. Validation must not
claim to prove visual correctness: SVG is checked for XML well-formedness,
Typst for syntax, and Excalidraw for JSON and essential schema fields.
Math uses KaTeX; the Mermaid check recognizes diagram types rather than
performing a full diagram render.

- Verified-by: `test:src/check/math.rs::undefined_command_flagged`
- Verified-by: `test:src/check/mermaid.rs::misspelled_type_flagged`

- Verified-by: `test:src/check/svg.rs::unclosed_tag_flagged`
- Verified-by: `test:src/check/svg.rs::svg_inside_code_fence_ignored`
- Verified-by: `test:src/check/typst.rs::unclosed_call_paren_flagged`
- Verified-by: `test:src/check/excalidraw.rs::wrong_type_and_missing_elements_flagged`

### req-ck0004: Strict JSON versus raw fallback

JSON, JSONC and JSON5 extensions MUST use strict JSON validation, aligned with
the reader's JSON.parse-based formatter. Invalid JSON produces an Error
diagnostic with line and column; the reader instead displays the original
text when parsing fails. The suffixes do not enable comments, trailing commas
or single-quoted strings.

- Verified-by: `test:src/check/json.rs::valid_json_passes`
- Verified-by: `test:src/check/json.rs::trailing_comma_flagged`
- Verified-by: `test:src/check/json.rs::reports_failure_location`

### req-ck0005: Offline diagnostics

`liveview check` MUST recursively collect supported checkable files in
deterministic order, excluding hidden/generated directories except
`.narration`, and report structured diagnostics with locations and severity
in human or JSON form. Exit 2 for errors or collection failure, 1 for
warnings with `--deny-warnings`, otherwise 0.

- Verified-by: `test:src/check/mod.rs::collect_skips_generated_hidden_directories`

### req-ck0006: Production quality gate

`liveview gate` MUST combine the checker with read-aloud resource coverage,
reject renderer errors, and compare warnings against the selected baseline
profile per book slug and diagnostic rule. New or increased warning counts
fail the gate; reduced counts pass. Baseline writing refuses to baseline
errors. This is a distinct CLI operation, not an assertion that sync itself
is blocking; see [publication](publication.md).

- Verified-by: `test:src/check/gate.rs::unchanged_or_reduced_warning_budget_passes`
- Verified-by: `test:src/check/gate.rs::increase_and_new_rule_are_regressions`
