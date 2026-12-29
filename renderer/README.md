# liveview-renderer

Turns Markdown into a typed document and static HTML while a site is published or built. The page is complete without a script and without the network. Every block has an id that narration, search and links can point to.

## Install and render

Install the release archive with `bun add ./liveview-renderer-0.1.0.tgz`. The package ships TypeScript modules. Use Bun or a TypeScript-aware bundler. Only the optional reader and styles belong in the browser.

```ts
import { render } from "liveview-renderer";

const source = "# Field notes\n\nA short walk.";
const { html, title, outline, blocks, resources, frontMatter, problems } = await render(source, {
  lang: "en",
  files: { "map.png": "<content hash>" }, // optional
});
```

| Result | Contents |
|---|---|
| `html` | The blocks. The host puts them in an element with the class `doc` and sets `lang` on it or above it |
| `title`, `outline` | Text of the first level 1 heading, and the headings that are not inside another block |
| `blocks` | The block list, for `liveview-renderer/contract` |
| `resources` | Each file that the page shows: its `path` from the document, and the content `hash` from `files`, or null. The renderer never reads a file |
| `frontMatter` | The text between the fences of front matter, or null |
| `problems` | What the author should know. Do not publish a document with an `error` |

The same source, version and language give the same bytes. Relative links stay relative; the host resolves them.

`renderTree` takes the same arguments and returns the page as `tree` instead of `html`: a [hast](https://github.com/syntax-tree/hast) root whose attributes have their HTML names. A host with a framework can turn it into its own elements, for example with `hast-util-to-jsx-runtime`; `toHtml` writes it as text.

To learn what a document needs, render it without `files` and read `resources`. With `files`, a file that is not in it is an error.

### Choose a style

Wrap the HTML in `<article class="doc" lang="en">`. Put `data-color-scheme="light"` or `"dark"` on an ancestor.

- **None** keeps native HTML. The host supplies layout and typography. Published diagrams carry their own drawing rules.
- **Base** adds overflow handling and sizing. Import `liveview-renderer/base.css`.
- **Theme** adds typography and colours. Import both styles in order, then set any `--doc-*` tokens or element rules you want to change.

```ts
import "liveview-renderer/base.css";
import "liveview-renderer/theme.css";
import { enhance } from "liveview-renderer/client";

const dispose = enhance(document.querySelector("article.doc")!);
// Call dispose() before replacing the article.
```

For formulas include `liveview-renderer/katex.css` and bundle the fonts locally. See [Styles](#styles) for the full list of hooks and [Add a component](#add-a-component) for an external catalog.

### Offline worker

`liveview-renderer/worker` exports `worker(lines, version, catalog?)`, an async generator of JSON lines. The host supplies the package version and an optional catalog. The first line is `{"version":"0.1.0","contract":4}`. Each subsequent line answers one `{source, lang, files?}` request in order. The reply is exactly `JSON.stringify(await render(source, options))`. An invalid request or thrown exception gives `{error: string}`. Document problems stay on the returned page.

`liveview render [--lang en] [--jobs 4] chapter.md ...` writes one result per successful file in input order. Errors name the file on stderr and cause a nonzero exit after the remaining files finish. Language defaults to `zh` in a `zh` directory and `en` elsewhere. No content is published. Nix provides the bundle and Bun. For Cargo builds, `just build` puts a standalone worker beside the binary. Linux uses `setpriv` from util-linux to terminate even a busy worker on parent exit.

Rust checks both version fields before sending source. Limits are 8 MiB of source, 16 MiB per request, 64 MiB per reply and 15 seconds per exchange including startup. The pool starts workers on demand, up to eight, capped by available cores and one worker per 768 MiB of available memory, with a minimum of one. A failed exchange discards its worker.

### Diagrams

A `mermaid` fence selects `diagram@1` from the default catalog. Import `catalog` from `liveview-renderer/components` to reuse its reader and lookup in a larger catalog. The `catalog` option replaces the default.

Only a page containing a diagram loads the publishing engine. It checks both widths against the source and stores static SVG, with a second drawing when the wide one needs a different layout on a phone. Both use the same target keys. CSS selects one at a time. A failed diagram keeps its source and reports the document line. The optional `enhance` script adds the full-screen viewer and uses the visible drawing.

In the source checkout run `bun tools/diagram-coverage.ts --library <directory>` from this package to check every Markdown page and both widths offline. The tool also accepts a JSON array of objects with a `code` string.

### Add a component

A catalog tells the parser which names open containers and which fences carry component data. Pass it to either rendering function. This complete example defines a note outside the package.

```ts
import { type Catalog, type ComponentDefinition, element, readBlocks, render } from "liveview-renderer";

export const note: ComponentDefinition = {
  live: false,
  labels: {},
  describe: ({ props }) => ({ text: String(props), targets: [], problems: [] }),
  view: ({ root, props, slot }) =>
    element("aside", root, element("strong", {}, String(props)), slot("body")),
};

export const catalog: Catalog = {
  containers: { note: [] },
  fences: [],
  async read(tree) {
    const blocks = readBlocks(tree, {
      block: ({ name, line, head }, body) => ({
        kind: "component", name, version: 1, line, props: head, slots: { body },
      }),
    });
    return { blocks, problems: [] };
  },
  get: (name, version) => name === "note" && version === 1 ? note : undefined,
};

const page = await render(":::note Before folding\nUse a **square**.\n:::", { lang: "en", catalog });
```

- `read(tree, lang)` sees the whole page. Each `RawBlock` has a name, line, opening `head` and a `body` of blocks or literal fence text. Name a container's implicit children in its array. Each such child ends at its next sibling or the parent's closing `:::`. A regular nested container has its own closing line. Nest up to 100 levels.
- `readBlocks` walks ordinary blocks and nested containers for you. Its optional `value(text)` gets a complete single-line `{{…}}` including the braces. Inside a table escape pipes as `\|`. Return `{ kind: "value", source: text, text: "42" }` to mark a live value. Return `undefined` to keep the literal. Code and math are opaque. For scoped syntax, write your own traversal.
- Put prose, images and listings in slots. The renderer prepares the formulas and listings in the returned blocks. Return one JSON props value and a version for each component. Raise the version when older props no longer fit.
- `describe` supplies canonical text, optional `spoken`, targets and problems. `prepare` can import an engine lazily and return JSON data, resources and problems. Both receive only props and language. The renderer skips preparation on description errors. Component problem lines count from one at the opening line. Catalog problems use document lines.
- `view` receives localized labels, props and prepared data. Use a semantic root with all the supplied attributes. Include every slot once in declaration order and mark each target with `data-target`. Nested blocks have their own targets. Keep controls under `data-chrome`. An unknown or failed component shows its text and slots, with an error. Without a description the fallback uses string props, a `text` or `source` field, or the name.
- Write deterministic definitions without a browser, network, clock or shared document state. Draw a readable page without scripts or component CSS. For styles use the shared tokens and selectors of at most one element's weight. Provide accessible names and keyboard controls in the document's language. Exercise a definition with `renderComponent(definition, block, lang)` from `liveview-renderer/testing`.
- A React host can read `renderTree(...).components?.[blockId]` for the name, version, props and prepared data. Match the id to the tree's `data-block` and pass the data to a host component. Keep its root and rendered slots. The HTML result omits this build-time data.

For optional behaviour set `live: true` and call `enhance(root, { "note@1": install })`. Each installer receives its component element and the page root and returns a cleanup function. Supply any state needed by the reader in attributes written by the view. Preserve the root and slots. Only a slotless view may replace its contents, marking changes with `data-changed`. Unknown versions keep their static view.

### Open catalog, closed versions

The renderer replaces the closed component list of ADR 0003 with checked registrations. Each version still has finite semantics. Content cannot supply scripts, styles or colours. Reject publication when a page has errors. The older Interactive View v1 vocabulary remains frozen for its adapter.

See [the author guide](AUTHORING.md) and [the machine-readable catalog](catalog.json). In a component folder add a `name.catalog.ts` registration with entry, description function and view. Give it examples in the entry. Put the view in `name.view.ts`, optional layout and appearance in `base.css` and `theme.css`, and a live installer named `enhance` in `name.client.ts`. Run `bun run catalog` inside the package. The generator updates the syntax, loaders, registry, reader imports, stylesheet imports and both guides. `bun run catalog --check` verifies them. Keep component selectors under `:where(.doc)`. Reuse `header(title, icon?)`, `icon(path)` and `disclosure(root, title, body, open?)` from `liveview-renderer/parts`. They return ordinary elements.

The default renderer loads definitions used on this page. Explicitly importing the full catalog gives synchronous lookup for every definition. `createCatalog(syntax, registrations)` applies the shared checker to host entries too. It resolves names, supplies the initial `bound` values and puts numbered children in the `items` slot. A scope owner receives its checked `state`. Only such an owner can contain a state fence. The built-in scope owner is `explore`. YAML loads only for data props.

GitHub alerts become callouts. NOTE and TIP use note, IMPORTANT uses key, and WARNING and CAUTION use warning. A details element becomes a native fold with the summary's plain title. Both remain readable offline.

### Exploration and charts

Put one `state` fence directly inside `:::explore Question`. Define named `controls` (slider, toggle or choice), `data` (rows, range or another dataset with optional filtering and calculated columns) and `values` (checked expressions). Inline `{{total | round(1)}}`, a `results` fence and a `chart` fence read the nearest scope. A standalone chart can take one Markdown table with a header, up to 500 rows and one to four series. Include units in the labels. A marker follows a numeric input or calculation along the horizontal axis. Use `markerLabel` for its caption. Omit axis labels to leave them unnamed. Results preserve the number unless you supply `digits`. By default the last bound chart shows its controls immediately below the plot, then a compact disclosure for the data table. Set `{controls=start}` or `{controls=end}` on the group to change that order. Bars run horizontally in series order. Lines have distinct dash patterns. A disclosure gives the exact values and opens on a `row:n` announcement.

Contract 4 records the starting values. Publication, printing and the page without scripts all show that state. Undefined calculations and magnitudes above 10¹⁵ show an unavailable message. The reader coalesces changes into one animation frame, updates the SVG in place and waits 400 ms for results to settle before announcing them. While a scope has `data-changed`, lookup returns the whole block. Reset restores precise targets.

For optional persistence pass `enhance(root, {}, store)`. The host scopes the store to this document and revision. Its synchronous `load(blockId)` returns a map of control names to primitive values or undefined. `save(blockId, values)` receives the current controls on each edit or reset. Keep these calls cheap and defer any disk writes. Invalid restored values are ignored. The renderer keeps no storage. Omit unused behaviours with `DOC_SKIP_explore`, `DOC_SKIP_results` and `DOC_SKIP_chart`.

### Figures and annotated listings

Write `:::figure`, one ordinary Markdown image or Mermaid fence, a blank line, caption prose and `:::`. Images need alternative text. With `files: { "leaf.png": { hash, width: 800, height: 600, src } }` the browser reserves the intrinsic ratio before the bytes arrive. The trusted host can supply a local address, an object URL or a data URL in `src`. Without it the document-relative address stays in place. Hash strings remain valid for files without size metadata. Missing files report their source line and show alternative text. The image opens at full size with Enter or a tap. Escape returns to the figure. Diagrams keep their own viewer.

Inside `:::listing Title` write one normal code fence followed by notes such as `:::at 3` or `:::at {lines="1-2 5"}` and their Markdown. Close the group with `:::`. The code keeps its own title, syntax colours, marks, copy control, id and targets. The narrator reads the notes and their line labels and skips the code. A walkthrough may also surround an annotated listing. A page without these behaviours can omit them with `DOC_SKIP_figure` and `DOC_SKIP_listing`.

### Steps and walkthroughs

Use `:::steps` with two to twelve `:::step Title` children for an ordered procedure. A `:::walkthrough Title` begins with one Mermaid or code fence and has two to nine steps. Give each step `{on="A B"}` for diagram nodes or `{on="1 3-5"}` for code lines. The checker reports missing targets at the step. Titles and bodies stay in reading order, with a localized step number in the spoken title.

The controls call `announce` on the mounted article. Each guide listens for places in its steps and resolves the corresponding parts through `locate`. The static page and print layout contain the complete sequence. Use `slotTags: { items: "ol" }` for a list slot whose child roots are list items. The preview builds one script for the versions present. Bundlers can set `DOC_SKIP_walkthrough`, `DOC_SKIP_tabs` or `DOC_SKIP_diagram` to true to omit unused installers.

### Tabs

A group holds two to five named alternatives. Each panel has a block for its title and its own body blocks. Without the script and when printing, every title and panel appears in order. With `enhance` and `base.css`, Left and Right wrap, Home and End jump to the ends, and focus selects the tab. Tab moves to the panel. Call `announce(root, { block, target: "block" })` before scrolling to a search result, narration cue or section link. It reveals the path through nested panels and folds without moving keyboard focus. Disposing the installation restores the original stack.

### Code

Fences and indented blocks keep their text. For a title and marked lines, write the opening fence followed by `ts title="Fold paper" {1,3-5}`. Numbers start at one and count blank lines. The caption, line numbers and controls are outside the code text. A shell or console listing can hold a curl command with a single-quoted JSON object or array after `-d`, `--data`, `--data-raw`, `--data-binary` or `--json`. The body gets JSON colours in place.

The theme shows numbers for five lines or more, for a listing with marked lines, or when the fence asks for them with `ts line-numbers`. The theme counts lines with CSS and gives each number an empty spoken alternative. The `line:n` targets are always present. A host can show numbers on all listings with `.doc [data-code] [data-target]::before { display: inline-block; }` or hide them all with `.doc [data-code] [data-target]::before { display: none; }`.

`render` and `renderTree` take an optional `languages` array. It replaces the [defaults](src/languages/defaults.ts). Import `languages` and the `CodeLanguage` type from `liveview-renderer/languages` to extend them. Each entry supplies a name, aliases, display label, licence and a lazy TextMate grammar with the same name. Include notices for the grammar and its dependencies in `THIRD-PARTY-NOTICES`. An unknown name stays on plain code and gets one information report per occurrence. An unnamed block and the case-insensitive names `text`, `txt`, `plain` and `plaintext` stay plain silently. The SSH grammar also accepts `sshd-config`, `sshd_config`, `sshdconfig` and `ssh_config`.

Set `codeLabels` to change captions at publication. Use lowercase keys. A fence spelling wins over its registered language name. A title in the source stays the title. This changes neither the code nor its block id.

```ts
const page = await render(source, {
  lang: "en",
  codeLabels: { shellscript: "terminal", zsh: "Z shell", "": "Example" },
});
```

Publish with Shiki's JavaScript engine. Each worker compiles an immutable language entry once, on first use, including simultaneous requests. Each has an isolated grammar registry so another page cannot add injections. Each block starts with fresh lexer state. Lines of 4,096 UTF-16 units or more stay plain to bound grammar work. Pages without registered code never load Shiki.

The optional reader script reveals copy buttons. It tries Clipboard first and falls back to copying a temporary selection. Mount once per page and dispose before replacing it.

```ts
import { enhance } from "liveview-renderer/client";

const stop = enhance(root); // optional second argument: an array of behaviours, each returning cleanup
stop();
```

## Reading rules

CommonMark, with GitHub's tables, strikethrough, task items and bare addresses, and these differences:

- Emphasis works beside Chinese punctuation, as in `**先折好。**再走`. One `~` is only a character.
- A line break in the source disappears between two Chinese or Japanese characters, also across emphasis. Elsewhere it is a space.
- Straight quotes become curly outside code and addresses. Dashes stay as typed.
- A link goes to `http`, `https`, `mailto`, `tel` or a relative address. Any other loses its address and is an error.
- A bare web address stops at `（）。，；：！？、「」『』【】《》`. Use an explicit Markdown link or angle brackets when the punctuation is part of the address.
- An image comes from a relative address. One that stands alone in its paragraph is a block, and its `alt` is the text.
- Front matter is `---` on the first line, keys, and `---` again. It is taken off and returned as text: the renderer needs none of it, and which keys exist is for the host to decide. A document that starts with a rule keeps it.

### Footnotes

Use a label without spaces. Indent further paragraphs, lists or code fences by four spaces.

```md
Check the gauge.[^level] Read it again at dusk.[^level]

[^level]: Use the lower edge of the pointer.

    Record the time beside the reading.
```

References are numbered by first use. The ordered list at the end links back to every occurrence. The list and links work in print and without scripts. Labels follow `lang` (Chinese for `zh` and its subtags, English otherwise). A call inside a link label follows the link so both remain usable. A missing note stays visible as typed.

IDs use a digest of the document by default. When combining documents, pass a unique `namespace` per mount, especially for identical sources. For example, use `render(source, { lang: "en", namespace: "left" })` and `"right"` for the other copy. The namespace does not change block records.

### Heading fragments

The `id` on a Markdown heading keeps the published Comrak fragment. Read its text before collapsing spaces, including inline code, TeX, link text and image alt text. Skip HTML tags, including unknown tags. A line break counts as a space unless it joins two CJK characters. Lowercase the text, keep Unicode letters, marks, numbers, connector punctuation and hyphens, and turn each ASCII space into one hyphen. Other characters, including the ideographic space U+3000, drop out. For example, `# F  $x$` gives `f--x` and `# Cell<T>` gives `cell`.

Skip empty fragments. For a duplicate, append the first free suffix from `-1`, `-2` and so on in document order. These fragments are independent of narration ids.

### Formulas

- Write `$x^2$` in prose. An opening sign touches the next character and a closing sign normally touches the last. `$x $`, `$10–$20`, `$HOME/$USER` and a closing sign followed by a digit stay text. A TeX command also allows a final equals sign or space, as in `$2 \times 3 = $ **6**`. Escape a literal dollar as `\$`.
- Write `$$x = 2$$` on its own for a display. It may span lines, including blank lines. The opening line can hold TeX. An unmatched opener leaves the rest of the page alone. Between words, double dollars use display layout within the paragraph.
- TeX keeps its quotes, stars and backslashes. In a Markdown table only, write `\|` for a pipe inside a formula.
- KaTeX runs at publish time, once the document contains formulas. It supplies both MathML and the visual layout. A preview shows unreadable TeX as typed. No macros carry over between formulas.

### Raw HTML

A browser's parser reads it, and only what a list names is written again, so none of the author's mark-up reaches the page.

- What Markdown can say becomes the same thing: `<b>` is strong text, `<table>` a table. Also `sub`, `sup`, `kbd`, `mark` and the like, `details`, `figure`, `dl`, and `align`. `div` and `span` disappear around their content.
- Scripts, frames and embedded objects are left out with their content. No `style`, `class`, `id` or event handler is kept.
- An unknown element such as `<T>` is most likely text, so its tags are shown as typed.
- An `<svg>` is one block, blank lines included. It keeps shapes, text, gradients and markers, and its look also from `style` attributes; ids are renamed so that drawings do not disturb each other. It stands on `--doc-plate`, because its colours are the author's. Give it an `aria-label`.

### Problems

Each has a `level`, a stable `code`, a `message`, `line` and `column` from 1, and sometimes a `hint`.

| Code | Level | Meaning |
|---|---|---|
| `unsupported` | error | Content beyond a [limit](#performance) |
| `component`, `component-syntax` | error | A component failed or the container structure is invalid. Definitions may add their own codes |
| `missing-footnote` | error | A reference has no definition |
| `unused-footnote` | information | No reference reaches this definition |
| `unknown-language` | information | An unregistered fence name |
| `DIAGRAM_NOT_READ`, `DIAGRAM_NOT_DRAWN` | error | An invalid diagram or unsupported diagram kind. Other diagram errors report differences between the source and drawing |
| `invalid-formula` | error | KaTeX could not read a formula. The location is its opening dollar sign |
| `unsafe-link` | error | The link goes to another scheme than the four above |
| `remote-file` | error | An image that is not beside the document |
| `missing-file` | error | An image that is not in `files` |
| `unsafe-html` | error | A script, a frame or an event handler; it is left out |
| `unknown-element` | error | A tag that no document needs |
| `stray-html` | error | Tags that do not match, or stand where they cannot |
| `html-attribute` | information | An attribute or a `<style>` without effect |
| `image-without-alt` | information | An image or drawing without words |

## Block contract

`liveview-renderer/contract` has the types and the digest, without dependencies.

- A block is a heading, a paragraph, or the text of a list item. Quotes and lists hold blocks and are none themselves; a block that says nothing has no record.
- A table is one block: a tab between cells, a line break between rows. An image or drawing is a block if it has words. Its element, `tag`, may be inside the element with `data-block`.
- Canonical text is what the page shows, with every run of spaces collapsed. A forced line break counts as a space.
- In contract 2 each inline formula occupies one U+FFFC. Its entry in `formulas` has the UTF-16 offset `at` in the final text and the original `tex` without delimiters. A display block has kind `math`, tag `div` and the TeX itself as text, trimmed at both ends.
- Contract 4 recognizes additional formula endings, including a final operator, comma, period, question mark, degree sign, combining mark or a number followed by 万 or 亿. Blocks containing newly recognized formulas get the U+FFFC text, TeX entries and corresponding ids. Heading fragments and code numbering are outside the digest.
- Contract 3 gives code kind `code`, tag `pre`, and the Markdown body with LF line endings, without fence delimiters or the newline separating the closing fence. Spaces, tabs and blank lines count. As elsewhere, an empty body has no record. A line has target `line:3`, and a range such as `line:3-5` includes both ends. Like table cells these are implicit, absent from `targets`. Language, title and marks are outside the digest.
- Contract 4 gives alerts and details component titles and their own ids. The body follows as ordinary blocks. Unchanged text retains its digest.
- Contract 4 adds component targets and inline values. A component's description provides its text. Its slots follow in order as separate blocks. Only the initial text of a value contributes to the digest.
- Each call contributes its displayed number to canonical text. A calling block has `footnoteCalls` in reading order. Each entry gives the note's `number` from 1 and `at`, the zero-based UTF-16 position of its first digit. Every block in that note has `footnote` equal to that number. A narrator can follow a call or read all notes at the end. Return links are chrome. These optional fields sit outside the digest.
- Every table record has `headerRows`, outside the digest. Markdown contributes one header row. HTML may have none, one or several. `row:n` and `cell:r,c` count body rows from 1, skipping all header rows. For example, with two header rows, `cell:1,2` is the second cell of the third row in the canonical text. Columns count cells from 1 in source order. `col:c` includes header cells. Pass the record to `locate(root, record, target)` to use its count. The id form reads the count from the rendered table.
- Call `announce(root, { block: id, target })` before scrolling. It opens enclosing details and dispatches one `place` event. Pass null at the end. Then `locate(root, id, target)` returns visible matches for `block`, a code line or range, `row:1`, `col:2`, `cell:1,2` (header excluded from row numbers), or a component key. Changed blocks resolve as a whole. Stale ids match nothing.
- The id is the digest of kind, text and inline formulas, then `.2`, `.3` for repeated content. Moving a block keeps its id.
- By default, `data-block`, `data-kind` and `data-line` are on the element. Text inside a nested `data-block`, such as a list in a list item, belongs to that block alone.
- A change of ids, text or grammar raises `CONTRACT` and is a breaking release.

## Styles

### Send just the styles a page uses

The complete imports above still work. For a static site, collect the ordered module names below when building the page and pass them to the host's CSS bundler. Include the result before the first paint. The selector runs at publication only.

```ts
import { render } from "liveview-renderer";
import { stylesFor } from "liveview-renderer/styles";

const page = await render(source, { lang: "en", sourceLines: false, compact: true });
const sheets = stylesFor(page.html, "theme");
```

Use `"none"` for no sheets, `"base"` for sizing or `"theme"` for both layers with Inter. For example, a page with just prose and a diagram selects `base/core.css`, `base/diagram.css`, `theme/core.css`, `fonts/inter.css` and `theme/diagram.css`, each under `liveview-renderer/`. Keep relative font URLs intact. Include KaTeX when the page contains formulas. Add external components' own sheets yourself.

For direct imports, `base/{chart,diagram,figure,tabs}.css` and `theme/{callout,chart,diagram,explore,figure,listing,results,steps,tabs,walkthrough}.css` are separate entries. `theme/parts.css` supplies shared headers, slots, icons and disclosures, including fold. Walkthrough uses the steps sheet too. Add `variants.css` after the theme or pick the groups you use from `variants/{labels,cards,code,wide,headings,tabs}.css` in that order. The code group includes the header and line number options. The tabs group includes joined bars.

`sourceLines: false` omits `data-line` and `data-sourcepos` for hosts without editor links. Source lines remain in the block list. `compact: true` on `render` shortens safe HTML data attributes, including empty values. The parsed DOM keeps their values. Use selectors rather than matching quote characters in serialized markup. `toHtml(tree, true)` gives the same compact spelling for a tree. Both options leave block ids, heading anchors and line targets intact.


The page is complete semantic HTML without any stylesheet. The following styles are optional:

| File | What it does |
|---|---|
| `liveview-renderer/base.css` | Keeps a document from breaking the page: wide tables and drawings scroll in their own box, images stay in the column, long words wrap. No colour, font or spacing |
| `liveview-renderer/theme.css` | The look, on top of `base.css` |
| `liveview-renderer/variants.css` | [Opt-in variants](#opt-in-variants) on top of the theme |
| `liveview-renderer/katex.css` | KaTeX layout and fonts for pages with formulas. Bundle its import and font URLs locally |

Bundle the local imports of `base.css` and `theme.css`, which include the diagram styles and Inter Variable Latin. The `liveview-renderer/fonts` entry exports `interResources` and `mathResources`. Keep the Inter stylesheet and its WOFF2 file together.

For offline storage, `mathResources` from `liveview-renderer` lists the installed package paths of the KaTeX stylesheet and all its fonts. Resolve them from the renderer, keeping the relative `fonts/` directory beside the stylesheet. These are shared style assets, separate from document-relative `resources`. The preview embeds the WOFF2 fonts.

Put the blocks in an element with the class `doc`, and `data-color-scheme="light"` or `"dark"` above it. Three ways to change the look:

- **Tokens.** [`theme.css`](src/styles/theme.css) lists the `--doc-*` tokens with their defaults, and [`ink.css`](src/styles/ink.css) is a complete theme made of them.
- **Rules.** Every selector of both files counts as one element, so any rule with a class wins without `!important`, as in `.doc h2 { … }`, and so does a later rule for the element alone. A reset such as `* { margin: 0 }` does not win. The files use no `@layer`, because a rule outside every layer would beat them; you may import them into a layer of your own.
- **Your own theme.** Leave `theme.css` out and write against the elements and the attributes below.

The following attributes are public, like the block ids.

| Attribute | On | Meaning |
|---|---|---|
| `data-block`, `data-kind`, `data-line` | Every block | Its id, its kind (`prose`, `table`, `image`, `math`, `code`, `component`), and its line in the source |
| `data-sourcepos` | Top-level containers without a block record | Their first line, as `12:1-12:1` |
| `data-formula` | `span` or `code` | A formula or its fallback. Use the block record for its text instead of reading two copies from the visual and MathML trees |
| `data-component` | Live root | Name and version, such as `note@1` |
| `data-slot` | Slot wrapper | Slot name |
| `data-value` | `span` | Source of an inline value |
| `data-fallback` | `div` | Component fallback |
| `data-code` | `figure` | The author’s language name, or empty |
| `data-unnumbered` | `figure` | A short listing whose numbers the theme hides |
| `data-target`, `data-marked` | `span` | Line key, with the second attribute on marked lines |
| `data-token` | `span` | Code colour role in the theme |
| `data-chrome` | Caption and copy button | Ignore for narration and copying |
| `data-scroll` | `div` or `pre` | A box that may scroll sideways. The keyboard can reach it |
| `data-table`, `data-drawing` | The same `div` | What is in it: one `table`, or one `svg` |
| `data-align` | `th`, `td`, `div` | `left`, `center` or `right`, if the author chose it |
| `data-task` | `li` | `open` or `done`. Its first element is the box |
| `data-tone` | `aside` | Callout kind, one of `key`, `note`, `prereq`, `warning` |
| `data-header`, `data-icon`, `data-disclosure` | `p`, `svg`, `details` | Shared heading, icon and fold |
| `data-copy-code` | `button` | Copy control in the code caption |
| `data-tabs`, `data-panel`, `data-inactive` | Group, panel, inactive panel | Enhanced tabs use `role=tablist`, `role=tab` with `aria-selected`, and `role=tabpanel` |
| `data-steps`, `data-step`, `data-figure` | Procedure, item, figure | Includes individual steps in guided components |
| `data-controls`, `data-results` | `div` | Inputs and result list |

Built-in live roots use `chart@1`, `diagram@1`, `explore@1`, `figure@1`, `listing@1`, `results@1`, `tabs@1` and `walkthrough@1`. The built-in slots are `body`, `caption`, `items` and `tail`. Static components have their own hooks such as `[data-tone]`. Use semantic elements and these hooks. Renaming a hook is a breaking change. Other classes, wrapper structure, generated ids, serialized props and drawing internals are private.

### Opt-in variants

Load `liveview-renderer/variants.css` after the base and theme, before the first paint. Set attributes on the document wrapper in the host template. A page can keep the same published HTML in every theme. No reader code is needed for styling.

```html
<article class="doc" data-doc-cards="prereq warning" data-doc-code="dark"
  data-doc-header="marked" data-doc-lines="off" data-doc-wide="code table diagram figure"
  data-doc-headings="numbered" data-doc-tabs="pills" data-doc-join>…</article>
```

| Attribute on `.doc` | Choice and values |
|---|---|
| `data-doc-cards` | Space-separated kinds to fill. Other kinds are bare. Empty makes all bare. Omit to keep the default mix. Set `--doc-card-bg`, `--doc-card-edge`, `--doc-card-padding` and `--doc-corner` per tone |
| `data-doc-code` | `dark` or `light` fixes the listing palette using CSS `light-dark()`. Omit to follow the page. Set `--doc-code-bg`, `--doc-code-fg`, `--doc-code-head` and override syntax tokens such as `--doc-code-keyword` on `[data-code]` |
| `data-doc-header`, `data-doc-lines` | `marked` adds three dots to a plain caption. `on` or `off` overrides automatic line numbers |
| `data-doc-wide` | Space-separated `code table diagram figure`. Widen top-level boxes including code tabs by `--doc-outset` per side (default 6rem). Assumes a centered column and keeps a 1rem screen gutter |
| `data-doc-headings` | `numbered` adds hierarchical counters to top-level h2 through h4. Anchor ids stay unchanged |
| `data-doc-tabs`, `data-doc-join` | `pills` replaces the underline. Presence of `data-doc-join` joins the enhanced bar to a panel that starts with code. Set `--doc-tab-ink` for the active pill and `--doc-tab-bar` for the joined bar |

```css
.doc { --doc-font: Georgia, serif; --doc-font-title: Georgia, serif; --doc-font-label: system-ui, sans-serif; }
.doc [data-tone="prereq"] { --doc-card-bg: var(--doc-surface); --doc-card-edge: 1px dashed var(--doc-line); }
.doc [data-code] { --doc-code-head: #222730; --doc-code-string: #a0dcff; }
```

### Field notes with no renderer styles

Use only this [example stylesheet](fixtures/field-notes.css) on a reading page. It supplies its own palette, typography, scrolling and tab states. The same markup works before enhancement and in print.

```css
/* Field notes. Load this file alone. */
.doc {
  --paper: #f0f6f1;
  --ink: #152d2d;
  --rule: #a4bdb2;
  --stamp: #096359;
  --wash: #dbece3;
  color: var(--ink);
  background: var(--paper);
  padding: clamp(1rem, 4vw, 3rem);
  font: 1.06rem/1.85 Georgia, serif;
  overflow-wrap: anywhere;
}
[data-color-scheme="dark"] body { background: #0a1d1d; }
[data-color-scheme="dark"] .doc {
  --paper: #112626;
  --ink: #edf6ed;
  --rule: #50716c;
  --stamp: #90e2ba;
  --wash: #1c3836;
}
.doc :is(h1,h2,h3,h4,[data-header],summary,figcaption) { font-family: system-ui, sans-serif; }
.doc :is(h1,h2,h3,h4) { margin-block: 1.8em .6em; line-height: 1.25; }
.doc h2 { border-top: .2em solid var(--stamp); padding-top: .6em; }
.doc h3, .doc a, .doc strong { color: var(--stamp); }
.doc :is(figure,blockquote,aside) { margin: 1.6em 0; }
.doc :is(aside,blockquote) { border-inline-start: .3em solid var(--stamp); padding: .25em 1em; }
.doc [data-tone="prereq"] { background: var(--wash); }
.doc [data-header] { font-weight: 700; letter-spacing: .06em; }
.doc :is(img,svg) { max-width: 100%; height: auto; }
.doc [data-component="diagram@1"] svg + svg { display: none; }
.doc [data-component="diagram@1"] svg:first-of-type:not(button svg) { display: block; margin: auto; background: white; }
.doc button svg { width: 1.4em; }
.doc [data-scroll] { overflow: auto; }
.doc table { border-collapse: collapse; }
.doc :is(th,td) { padding: .4em .8em; border: 1px solid var(--rule); }
.doc :is(th,code) { background: var(--wash); }
.doc code { padding: .1em .25em; font: .88em ui-monospace, monospace; }
.doc [data-code] { border: 1px solid var(--rule); background: var(--wash); }
.doc figcaption { padding: .45em .9em; font-size: .8em; }
.doc pre { margin: 0; padding: 1em; line-height: 1.55; overflow: auto; }
.doc pre code { padding: 0; background: none; }
.doc [data-token="keyword"] { font-weight: bold; }
.doc [data-token="string"] { color: var(--stamp); }
.doc [data-token="comment"] { font-style: italic; }
.doc [data-marked] { text-decoration: underline; }
.doc :is(button,summary) { cursor: pointer; font: 600 .9rem system-ui, sans-serif; }
.doc button { color: inherit; background: transparent; border: 0; padding: .5em .8em; }
.doc [data-copy-code] { float: right; padding-block: 0; }
.doc details { margin-block: 1em; }
.doc summary { padding-block: .75em; color: var(--stamp); }
.doc [data-icon] { display: none; }
.doc [role="tablist"] { overflow-x: auto; white-space: nowrap; }
.doc [role="tab"] { min-height: 44px; }
.doc [role="tab"][aria-selected="true"] { background: var(--stamp); color: var(--paper); }
.doc [role="tabpanel"] [data-code] { margin-top: 0; }
@media screen {
  .doc [data-inactive], .doc [role="tabpanel"] > [data-header] { display: none; }
}
@media print {
  .doc [role="tablist"], .doc button { display: none; }
}
```

## Performance

Speed is part of the contract. `just renderer-check` fails when one of these does not hold:

| What | Limit | Now |
|---|---|---|
| Time for ordinary documents, as a multiple of a reference loop in `test/bench.ts` over 10,000 characters | English 1.3, Chinese 1.9, mixed 1.5 | 0.47, 0.89, 0.75 |
| Time for four times the length, for ordinary documents and about 40 hostile ones. In step it is 4, with the square of the length 16 | 8 | 1 to 7.1 |
| Core `base.css` after gzip | 700 bytes | 652 |
| Core `theme.css` after gzip | 3,000 bytes | 2,784 |
| Optional `variants.css` after gzip, separate to keep default pages unchanged | 1,800 bytes | 1,603 |
| Diagram styles, font declaration and imports after gzip | 3,200 bytes | 2,785 |
| Component styles after gzip | 2,700 bytes | 2,551 |
| Inter WOFF2 | 50,000 bytes | 48,256 |
| The package's own code, minified, after gzip | 54,500 bytes | 54,035 |
| Language registry with grammars, minified and gzipped | 170,000 bytes | 159,819 |
| Reader script, minified and gzipped | 15,000 bytes | 14,205 |
| Contract with DOM lookup, minified and gzipped | 2,200 bytes | 1,229 |

Footnote parsing, localised links, narration offsets and compact output add 500 bytes to the publishing budget. The reader budget stays unchanged.

Responsive tick selection, reference labels and control placement add 2,000 bytes to the publishing budget, 1,000 to the reader and 200 to the component styles. The shared expression kernel, control bindings and live SVG updates add 9,300 bytes to the full reader limit. Publishing controls, readouts and chart geometry adds 4,000 bytes to the own-code limit and their styles add 500 bytes to the component limit.

Image metadata, captions and line-note validation add 2,000 bytes to the publishing limit. The image viewer and listing layout add 400 bytes to the component style limit. The numbered buttons add 100 bytes to the reader allowance. The guide adds 500 bytes to the component style limit for the ordered rail and diagram surface, and 1,100 bytes to the reader limit for place lookup, buttons and resize handling. The publishing budget includes 15,000 additional bytes for the lazy checker, state and expression evaluation, and component definitions. Shared controls and callout styles have a separate budget. The diagram model, drawing checks and static SVG adapter add 10,000 bytes to the publishing budget. The viewer adds 2,500 bytes to the reader budget. The catalog, raw syntax, parallel preparation and validated slot views add 3,000 bytes to the own-code budget. The code listing, registry and Shiki adapter add 3,000 bytes to the own-code budget. The two palettes, line numbers, marks, frame and controls add 700 to the theme budget. Grammar data and reader behaviour have separate budgets. The time limits for prose are unchanged.

`bun run bench` prints the numbers, including the time per formula (about 0.09 ms for a fraction and a power on a workstation). The generated documents, which are dense with marks, take 4 to 7 ms for 10,000 characters; real chapters take about 3 ms, and 2 ms is the median for a whole one. More than nine tenths of that is Markdown parsing.

**Limits.** The Markdown parser compares some marks with every other one of a paragraph. Beyond these numbers, which are far above what a person writes, a mark is text and the document gets an `unsupported` error: in one paragraph, heading or cell, 2,000 marks for emphasis, 5,000 links, 5,000 images and 100 comments; 100 backticks in a row; 200 columns before a quote or a list item; 100 blocks inside each other; and 100,000 missing table cells in a document.

**Workers.** Only compiled grammars are shared within a worker, so any number of workers can render at once, and in any order.

**In the reader.** Prose needs no script. Nothing sets `content-visibility`: it saves WebKit about 30 ms on the longest chapters, but the page then has the wrong height, a saved scroll position lands on another paragraph, and scrolling back moves the text under the reader.

## Working on it

```bash
just renderer-pack                  # verify and write the archive, inventory and checksums to renderer/dist
just renderer-check                 # types, lint, layers, imports, tests and budgets
just renderer-page chapter.md       # one HTML page in both themes; prints its path
```

Run these commands in the source checkout. The packer uses the locked dependency graph to include licence notices, checks the fixtures, builds twice and verifies an install in a temporary directory. To check a downloaded archive and inventory, run `sha256sum -c SHA256SUMS` beside them.

The code follows the repository's TypeScript guideline. Problems are data and only the optional reader script has a lifetime, so it uses plain functions and no Effect. Also:

- No UI framework. A view is a function from the typed document to a tree, and only `html.ts` writes HTML, so all escaping is in one place.
- No document state survives a call.
- `src/contract/` imports nothing. `src/core/` never imports components, a catalog or code languages; they are arguments.
- `src/expression/` imports nothing either. It is the expression language and state kernel of LiveView's Interactive View, offered as `liveview-renderer/expression`.
- Only `entry.ts` files re-export, and only other packages import them.
- Write fixtures yourself. Never copy a text from a book or a site. After a deliberate change, record the block lists again with `UPDATE_FIXTURES=1 bun run test`.
