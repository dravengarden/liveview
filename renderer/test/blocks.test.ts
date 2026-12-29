import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { type Element, Window } from "happy-dom";
import { type RenderResult, render } from "../src/entry.ts";

const fixture = (name: string): URL => new URL(`../fixtures/${name}`, import.meta.url);

const pageOf = ({ html }: RenderResult): Element => {
  const { document } = new Window();
  document.body.innerHTML = html;
  return document.body;
};

/** A block's own text, read from the page the way a player does. */
function ownText(root: Element): string {
  let text = "";
  const visit = (element: Element): void => {
    for (const node of element.childNodes) {
      if (node.nodeType === 3) text += node.textContent;
      else if (node.nodeType === 1) {
        const child = node as unknown as Element;
        if (child.matches("[data-block], [data-chrome]")) continue;
        visit(child);
      }
    }
  };
  visit(root);
  return text.replace(/\s+/gu, " ").trim();
}

for (const lang of ["en", "zh"]) {
  const load = async (): Promise<RenderResult> =>
    render(await readFile(fixture(`prose.${lang}.md`), "utf8"), { lang });

  test(`the ${lang} fixture has its recorded blocks`, async () => {
    const { blocks, problems } = await load();
    assert.deepEqual(problems, []);
    // `UPDATE_FIXTURES=1 bun run test` records them again after a deliberate change.
    const recorded = fixture(`prose.${lang}.blocks.json`);
    const actual = `${JSON.stringify(blocks, null, 2)}\n`;
    if (process.env["UPDATE_FIXTURES"]) await writeFile(recorded, actual);
    assert.equal(actual, await readFile(recorded, "utf8"));
  });

  test(`the ${lang} page shows exactly its blocks, in order`, async () => {
    const result = await load();
    const roots = [...pageOf(result).querySelectorAll("[data-block]")];
    assert.deepEqual(
      roots.map((root) => ({
        id: root.getAttribute("data-block"),
        kind: root.getAttribute("data-kind"),
        line: Number(root.getAttribute("data-line")),
        tag: root.localName,
        text: ownText(root),
      })),
      result.blocks.blocks.map(({ id, kind, line, tag, text }) => ({ id, kind, line, tag, text })),
    );
  });

  test(`the ${lang} page is the same on every run`, async () => {
    assert.deepEqual(await load(), await load());
  });
}

test("a block keeps its id when it moves, and equal blocks are told apart", async () => {
  const ids = async (source: string): Promise<readonly string[]> =>
    (await render(source, { lang: "en" })).blocks.blocks.map(({ id }) => id);
  const [a, b] = await ids("one\n\ntwo");
  assert.deepEqual(await ids("new\n\ntwo\n\none\n\none"), [(await ids("new"))[0], b, a, `${a}.2`]);
  // The mark-up around the text is not part of the id.
  assert.deepEqual(await ids("- **one**"), [a]);
});

test("every top-level block can be found by its first line", async () => {
  const page = pageOf(await render("# a\n\n- b\n- c\n\n> d\n\n---\n", { lang: "en" }));
  assert.deepEqual(
    [...page.children].map((child) => child.getAttribute("data-sourcepos")),
    ["1:1-1:1", "3:1-3:1", "6:1-6:1", "8:1-8:1"],
  );
});
