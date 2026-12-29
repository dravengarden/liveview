# Changelog

## 0.1.0 (unreleased)

- Render prose to static HTML: headings, paragraphs, lists with tasks, quotes, rules, emphasis, links and inline code.
- Render tables, images and raw HTML. HTML and static SVG are written again from an allowed list.
- List the files a document needs in `resources`, and return front matter as text.
- Report problems with a stable code, line and column. Formulas and code blocks are errors for now.
- List every block with a stable id (contract 1).
- Add `/expression`: the expression language, interpolation and state kernel of LiveView's Interactive View.
- One stylesheet, themed with `--doc-*` tokens.
