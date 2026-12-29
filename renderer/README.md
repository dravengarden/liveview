# liveview-renderer

Turns Markdown into a typed document and static HTML while a site is published or built. The page is complete without a script and without the network. Every block has an id that narration, search and links can point to.

```ts
import { render } from "liveview-renderer";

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

**So far** code blocks and formulas are shown as typed, with an error.

## Reading rules

CommonMark, with GitHub's tables, strikethrough, task items and bare addresses, and these differences:

- Emphasis works beside Chinese punctuation, as in `**先折好。**再走`. One `~` is only a character.
- A line break in the source disappears between two Chinese or Japanese characters, also across emphasis. Elsewhere it is a space.
- Straight quotes become curly outside code and addresses. Dashes stay as typed.
- A link goes to `http`, `https`, `mailto`, `tel` or a relative address. Any other loses its address and is an error.

- An image comes from a relative address. One that stands alone in its paragraph is a block, and its `alt` is the text.
- Front matter is `---` on the first line, keys, and `---` again. It is taken off and returned as text: the renderer needs none of it, and which keys exist is for the host to decide. A document that starts with a rule keeps it.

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
| `unsupported` | error | A code block or a formula, until they are supported. Write `\$` for a dollar sign that is taken for a formula |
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
- The id is the digest of kind and text, then `.2`, `.3` for repeated content. Moving a block keeps its id.
- In the page, `data-block`, `data-kind` and `data-line` are on the element. Text inside a nested `data-block`, such as a list in a list item, belongs to that block alone.
- A change of ids, text or grammar raises `CONTRACT` and is a breaking release.

## Themes

Import `liveview-renderer/styles.css` once, and put `data-color-scheme="light"` or `"dark"` above the document. A host changes the look only by setting `--doc-*` tokens; [`document.css`](src/styles/document.css) lists them with their defaults, and [`themes/ink.css`](src/styles/themes/ink.css) is a complete example.

## Working on it

```bash
just renderer-check                 # types, lint, layers, imports and tests
just renderer-page chapter.md       # one HTML page in both themes; prints its path
```

The code follows the repository's [TypeScript guideline](../specs/architecture/typescript.md). Problems are data and nothing here has a lifetime, so it uses plain functions and no Effect. Also:

- No UI framework. A view is a function from the typed document to a tree, and only `html.ts` writes HTML, so all escaping is in one place.
- `src/contract/` imports nothing. `src/core/` never imports components, a catalog or code languages; they will be arguments.
- `src/expression/` imports nothing either. It is the expression language and state kernel of LiveView's Interactive View, offered as `liveview-renderer/expression`.
- Only `entry.ts` files re-export, and only other packages import them.
- Write fixtures yourself. Never copy a text from a book or a site. After a deliberate change, record the block lists again with `UPDATE_FIXTURES=1 bun run test`.
