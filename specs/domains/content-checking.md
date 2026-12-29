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

The v1 checker and renderer MUST share the Comrak options builder in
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

The v1 validator registry MUST check Markdown structure, math, Mermaid, inline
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

### req-ck0007: Version 2 publication report

The default check and production gate retain the version 1 policy during
migration. To compare both answers, run the two checks on the same paths.

```sh
liveview check --json shelf/
liveview check --body-v2 --json shelf/
liveview check --body-v2=atlas,field-notes --json shelf/
liveview check --body-v2 chapter.md
```

Bare `--body-v2` selects all text editions and standalone Markdown. Use
`--body-v2=SLUG` with the equals sign for a book in the input paths. Repeat
it or separate slugs with commas. An unmatched slug fails the command.
Unselected books, audio scripts and standalone data files retain v1 checks.
The report runs offline and changes neither publication nor the gate baseline.

Selected Markdown MUST use the publication worker's problems, including
the catalog names and suggested fixes in the [component guide](../../renderer/AUTHORING.md).
The checker retains footnote, reference, chapter link and delimiter checks.
It confirms literal emphasis and display delimiters against published block
text and resolves picture references within the edition, including fallback
to the default language. The production gate still audits spoken companions
and book structure.

`--json` and `--format json` write one JSON array to stdout in input order,
with sorted directory traversal. Each finding has the following fields.

| Field | Meaning |
| --- | --- |
| `file` | Input path as checked |
| `line`, `col`, `end_line`, `end_col` | One-based location. Worker findings are points with UTF-16 columns |
| `source`, `rule` | Validator and stable diagnostic code. For `renderer`, `rule` is the worker code verbatim |
| `severity` | `error`, `warning` or `info`. Worker information maps to `info` |
| `message` | Description for the author |
| `hint`, `snippet` | Suggested fix and source excerpt, each a string or null |

Errors exit 2. Warnings alone exit 1 with `--deny-warnings`. Otherwise the
command exits 0, including when only notices are present. Collection,
selection and worker failures exit 2 with a diagnostic on stderr instead
of a partial JSON report.

To repeat a check, the CLI remembers up to 32,768 hashes of clean v2 pages
without image resources under `$XDG_CACHE_HOME/liveview/check-v2` (default
`~/.cache/liveview/check-v2`). The key covers the worker, language and exact
source. The cache holds no paths, diagnostics or text. House rules, including
checks of relative links, run on every invocation. Use `--body-v2 --no-cache`
for a fresh report without reading or writing this file.

After the last v1 book migrates, retire the Markdown KaTeX pass, Mermaid
type check, inline SVG XML check and legacy Interactive View fence pass
for text chapters. Retain standalone validators and house rules. Retire
the v1 selector and gate baseline only once spoken sources and warning
budgets have their replacement policy.

- Verified-by: `test:src/check/body.rs::selection_does_not_consume_paths`
- Verified-by: `test:src/check/body.rs::worker_reports_all_problems_and_catalog_suggestions`
- Verified-by: `test:src/check/body.rs::selected_text_uses_edition_fallback_and_preserves_notices`
- Verified-by: `test:src/check/body.rs::confirm_emphasis_against_published_text`
- Verified-by: `test:src/check/body.rs::cached_pages_recheck_links_and_never_hide_missing_pictures`
- Verified-by: `test:src/check/body/cache.rs::only_exact_worker_inputs_hit`
