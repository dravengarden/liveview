# liveview-renderer

Turns Markdown into a typed document and static HTML while a site is published or built. The page is complete without a script and without the network. Every block has an id that narration, search and links can point to.

```ts
import { render } from "liveview-renderer";

const { html, title, outline, blocks, problems } = await render(source, { lang: "en" });
```

| Result | Contents |
|---|---|
| `html` | The blocks. The host puts them in an element with the class `doc` and sets `lang` on it or above it |
| `title`, `outline` | Text of the first level 1 heading, and the headings that are not inside another block |
| `blocks` | The block list, for `liveview-renderer/contract` |
| `problems` | What the author should know. Do not publish a document with an `error` |

The same source, version and language give the same bytes. Relative links stay relative; the host resolves them.

**So far** it renders prose. Code blocks, images and raw HTML are shown as typed, with an error. Table and formula syntax is not recognised yet: it is read as ordinary text, without an error.

## Reading rules

CommonMark, with GitHub's strikethrough, task items and bare addresses, and these differences:

- Emphasis works beside Chinese punctuation, as in `**先折好。**再走`. One `~` is only a character.
- A line break in the source disappears between two Chinese or Japanese characters, also across emphasis. Elsewhere it is a space.
- Straight quotes become curly outside code and addresses. Dashes stay as typed.
- A link goes to `http`, `https`, `mailto`, `tel` or a relative address. Any other loses its address and is an error.

## Block contract

`liveview-renderer/contract` has the types and the digest, without dependencies.

- A block is a heading, a paragraph, or the text of a list item. Quotes and lists hold blocks and are none themselves; a block that says nothing has no record.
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

- `src/contract/` imports nothing. `src/core/` never imports components, a catalog or code languages; they will be arguments.
- Only `entry.ts` files re-export, and only other packages import them.
- Write fixtures yourself. Never copy a text from a book or a site. After a deliberate change, record the block lists again with `UPDATE_FIXTURES=1 bun run test`.
