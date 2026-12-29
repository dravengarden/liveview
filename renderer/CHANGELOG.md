# Changelog

## 0.1.0 (unreleased)

- Render prose to static HTML: headings, paragraphs, lists with tasks, quotes, rules, emphasis, links and inline code.
- Render tables, images and raw HTML. HTML and static SVG are written again from an allowed list.
- List the files a document needs in `resources`, and return front matter as text.
- Report problems with a stable code, line and column. Formulas and code blocks are errors for now.
- List every block with a stable id (contract 1).
- Add `/expression`: the expression language, interpolation and state kernel of LiveView's Interactive View.
- Two optional stylesheets: `base.css` keeps a page whole, `theme.css` is the look, with `--doc-*` tokens. Any rule of a host wins.
- Return the page as a hast tree with `renderTree`. No UI framework.
- Keep the time in step with the length of any document. Marks beyond the limits in the README are text, with an error.
- Budgets for time, growth and size are part of the tests.
