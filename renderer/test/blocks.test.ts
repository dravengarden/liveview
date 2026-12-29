import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { type Element, Window } from "happy-dom";
import { type RenderResult, render, renderTree, toHtml } from "../src/entry.ts";

const fixture = (name: string): URL => new URL(`../fixtures/${name}`, import.meta.url);

const pageOf = ({ html }: RenderResult): Element => {
  const { document } = new Window();
  document.body.innerHTML = html;
  return document.body;
};

/** A block's own text, read from the page the way a player does. */
function ownText(root: Element): string {
  if (root.getAttribute("data-kind") === "code") return root.textContent;
  if (root.getAttribute("data-kind") === "math") return root.querySelector("annotation")?.textContent ?? "";
  if (root.getAttribute("data-kind") === "image") {
    const shown = root.querySelector("img, svg");
    return shown?.getAttribute("alt") ?? shown?.getAttribute("aria-label") ?? "";
  }
  if (root.getAttribute("data-kind") === "table") {
    return [...root.querySelectorAll("tr")]
      .map((row) => [...row.querySelectorAll("th, td")].map(proseText).join("\t")).join("\n");
  }
  return proseText(root);
}

function proseText(root: Element): string {
  let text = "";
  const visit = (element: Element): void => {
    for (const node of element.childNodes) {
      if (node.nodeType === 3) text += node.textContent;
      else if (node.nodeType === 1) {
        const child = node as unknown as Element;
        if (child.matches("[data-block], [data-chrome]")) continue;
        if (child.hasAttribute("data-formula")) text += "\uFFFC";
        else visit(child);
      }
    }
  };
  visit(root);
  return text.replace(/\s+/gu, " ").trim();
}

for (const [name, lang] of [["notes", "en"], ["components", "en"], ["code", "en"], ["math", "en"], ["prose", "en"], ["prose", "zh"], ["parts", "en"], ["parts", "zh"]] as const) {
  const options = { lang, files: { "leaf.svg": "hash-of-leaf" } };
  const source = (): Promise<string> => readFile(fixture(`${name}.${lang}.md`), "utf8");
  const load = async (): Promise<RenderResult> => render(await source(), options);

  test(`the ${lang} ${name} fixture has its recorded blocks`, async () => {
    const { blocks, problems } = await load();
    assert.deepEqual(problems, []);
    // `UPDATE_FIXTURES=1 bun run test` records them again after a deliberate change.
    const recorded = fixture(`${name}.${lang}.blocks.json`);
    const actual = `${JSON.stringify(blocks, null, 2)}\n`;
    if (process.env["UPDATE_FIXTURES"]) await writeFile(recorded, actual);
    assert.equal(actual, await readFile(recorded, "utf8"));
  });

  test(`the ${lang} ${name} page shows exactly its blocks, in order`, async () => {
    const result = await load();
    if (name === "components") {
      // happy-dom stops at an SVG style element. Use the HTML parser for
      // compound views whose spoken text can differ from their visible text.
      const ids: string[] = [];
      const visit = (node: DefaultTreeAdapterTypes.ChildNode) => {
        if (!("tagName" in node)) return;
        const id = node.attrs.find(attr => attr.name === "data-block")?.value;
        if (id) ids.push(id);
        node.childNodes.forEach(visit);
      };
      parseFragment(result.html).childNodes.forEach(visit);
      assert.deepEqual(ids, result.blocks.blocks.map(record => record.id));
      return;
    }
    const roots = [...pageOf(result).querySelectorAll("[data-block]")];
    assert.deepEqual(
      roots.map((root) => ({
        id: root.getAttribute("data-block"),
        kind: root.getAttribute("data-kind"),
        line: Number(root.getAttribute("data-line")),
        text: ownText(root),
      })),
      result.blocks.blocks.map(({ id, kind, line, text }) => ({ id, kind, line, text })),
    );
    for (const [index, root] of roots.entries()) {
      const tag = result.blocks.blocks[index]?.tag ?? "";
      assert.ok(root.localName === tag || root.querySelector(tag), `${tag} is in ${root.localName}`);
    }
  });

  test(`the ${lang} ${name} tree is the page`, async () => {
    const { html, ...rest } = await load();
    const { tree, components: _components, ...others } = await renderTree(await source(), options);
    assert.equal(toHtml(tree), html);
    assert.deepEqual(others, rest);
  });

  test(`the ${lang} ${name} page is the same on every run`, async () => {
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
    [...page.children].map((child) => child.getAttribute("data-line") ?? child.getAttribute("data-sourcepos")),
    ["1", "3:1-3:1", "6:1-6:1", "8:1-8:1"],
  );
});
