# Changelog

## 0.1.0 (unreleased)

- Add checked exploration scopes with host-managed controls, live results and SVG charts. Preserve published values in print.
- Add captioned figures, host image dimensions and offline addresses, and line notes on existing listings.
- Add numbered procedures and walkthroughs that follow diagram nodes or code lines.
- Add printable tabs with keyboard navigation and reading-place selection.
- Table records include the header row count for narration and lookup. Their digests stay the same.
- Contract 4 maps GitHub alerts and details to callouts and folds. Add the generated catalog, typed props, scope checks and shared view parts.

- Preserve published Markdown heading fragments and leave full-width punctuation outside bare web links.
- Contract 4 recognizes more inline formula endings. Only blocks with newly recognized formulas change canonical text and digest.
- Center code captions and hide numbers on listings shorter than five lines unless marked or requested with `line-numbers`. Every line keeps its target.
- Render Mermaid fences with the built-in diagram component. Ship responsive SVG, Inter and an optional full-screen viewer in the shared reader script.
- Contract 4 adds component descriptions, ordered slots, inline values, targets, lookup and place events. Catalogs and versioned reader behaviours are host arguments.
- Contract 3 replaces the prose fallback for code with exact body text and line targets. Other block ids are unchanged. Publish syntax colours with the registered languages and optionally enable copy with `enhance`.

- Render prose to static HTML: headings, paragraphs, lists with tasks, quotes, rules, emphasis, links and inline code.
- Render tables, images and raw HTML. HTML and static SVG are written again from an allowed list.
- List the files a document needs in `resources`, and return front matter as text.
- Report problems with a stable code, line and column.
- List every block with a stable id.
- Contract 2 adds inline formula positions and TeX to prose and table digests. Standalone displays are math blocks. Formula-free pages keep their HTML, block ids and text.
- Typeset formulas with KaTeX and MathML at publish time. Add optional `katex.css`, the offline `mathResources` list and `invalid-formula` errors.
- Add `/expression`: the expression language, interpolation and state kernel of LiveView's Interactive View.
- Two optional stylesheets: `base.css` keeps a page whole, `theme.css` is the look, with `--doc-*` tokens. Any rule of a host wins.
- Return the page as a hast tree with `renderTree`. No UI framework.
- Keep the time in step with the length of any document. Marks beyond the limits in the README are text, with an error.
- Budgets for time, growth and size are part of the tests.
