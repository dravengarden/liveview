// Tables, images, front matter, formulas and the places of problems.

import assert from "node:assert/strict";
import { test } from "node:test";
import { filePath } from "../src/core/address.domain.ts";
import { type RenderOptions, type RenderResult, render } from "../src/entry.ts";

const load = (source: string, options: Partial<RenderOptions> = {}): Promise<RenderResult> =>
  render(source, { lang: "en", ...options });

const bare = (html: string): string => html.replace(/ data-(?:block|kind|line|sourcepos)="[^"]*"/g, "");

const codes = ({ problems }: RenderResult): readonly unknown[] =>
  problems.map(({ level, code, line, column }) => [level, code, line, column]);

test("a table keeps alignment, and a pipe in code; short rows are filled", async () => {
  const result = await load("| a | b |\n|:-:|--:|\n| `x \\| y` |\n| 1 | 2 | 3 |\n");
  assert.deepEqual(result.problems, []);
  assert.equal(
    bare(result.html),
    '<div data-table="" data-scroll="" tabindex="0" role="group" aria-label="Table"><table>' +
      '<thead><tr><th data-align="center">a</th><th data-align="right">b</th></tr></thead>' +
      '<tbody><tr><td data-align="center"><code>x | y</code></td><td data-align="right"></td></tr>' +
      '<tr><td data-align="center">1</td><td data-align="right">2</td></tr></tbody></table></div>',
  );
  const [record] = result.blocks.blocks;
  assert.deepEqual([record?.kind, record?.tag, record?.text], ["table", "table", "a\tb\nx | y\t\n1\t2"]);
  assert.match((await load("|a|\n|-|", { lang: "zh" })).html, /aria-label="表格"/);
});

test("an image lists its file once, with the host's hash, and nothing is read", async () => {
  const source = "![one](./img/../a%20b.png#x)\n\nin ![two](<a b.png>) text ![three](../c.png \"t\")\n";
  const open = await load(source);
  assert.deepEqual(open.resources, [{ path: "a b.png", hash: null }, { path: "../c.png", hash: null }]);
  assert.deepEqual(open.problems, []);
  const closed = await load(source, { files: { "a b.png": "h1" } });
  assert.deepEqual(closed.resources, [{ path: "a b.png", hash: "h1" }, { path: "../c.png", hash: null }]);
  assert.deepEqual(codes(closed), [["error", "missing-file", 3, 27]]);
  assert.match(closed.html, /<p [^>]*data-kind="image"[^>]*><img src="\.\/img\/\.\.\/a%20b\.png#x" alt="one"/);
  assert.doesNotMatch(closed.html, /c\.png/);
  assert.match(closed.html, /<span data-missing="">three<\/span>/);
  assert.match(open.html, /src="\.\.\/c\.png" alt="three" title="t"/);
  // An image in a sentence has no words there; one that stands alone is a block.
  assert.deepEqual(closed.blocks.blocks.map(({ kind, text }) => [kind, text]), [["image", "one"], ["prose", "in text"]]);
  assert.deepEqual((await load("![a](constructor)", { files: {} })).resources, [{ path: "constructor", hash: null }]);
});

test("an image without words is information; one from elsewhere is an error", async () => {
  assert.deepEqual(codes(await load("![](a.png)")), [["information", "image-without-alt", 1, 1]]);
  assert.deepEqual(codes(await load('<img src="a.png" alt="">')), []);
  for (
    const address of [
      "https://example.com/a.png", "//example.com/a.png", "/a.png", "data:image/png,x", "javascript:x", "\\\\\\\\h/a.png",
      "file:///a", "java&#9;script:x", "", "#a", "..", "a%2f..%2fb",
    ]
  ) {
    for (const source of [`x\n\n![a](<${address}>)`, `x\n\n<img alt="a" src="${address}">`]) {
      const result = await load(source, { files: {} });
      assert.deepEqual(codes(result), [["error", "remote-file", 3, 1]], source);
      assert.ok(!result.html.includes("<img"), source);
      assert.deepEqual(result.resources, []);
    }
  }
});

test("a path is read the way a browser reads it", () => {
  assert.equal(filePath("a/./b//../c.png?q#f"), "a/c.png");
  assert.equal(filePath("../../a.png"), "../../a.png");
  assert.equal(filePath("100%.png"), "100%.png");
  assert.equal(filePath("%E5%8F%B6.png"), "叶.png");
});

test("front matter is taken off, and every line stays where it was", async () => {
  const result = await load("\uFEFF---\r\ntitle: \"A: b\"\r\ntags:\r\n  - c\r\n# note\r\n\r\n---\r\n# D\r\n\r\n![](e.png)\r\n");
  assert.equal(result.frontMatter, 'title: "A: b"\ntags:\n  - c\n# note\n');
  assert.equal(result.title, "D");
  assert.deepEqual(result.blocks.blocks.map(({ text, line }) => [text, line]), [["D", 8]]);
  assert.deepEqual(codes(result), [["information", "image-without-alt", 10, 1]]);
});

test("a document that starts with a rule keeps its text", async () => {
  for (const source of ["---\n\na: b\n\n---\n", "---\nsome words\n---\n", "---\na: b\n", "a\n\n---\nb: c\n---\n", "---\n---\n"]) {
    const result = await load(source);
    assert.equal(result.frontMatter, null, source);
    assert.equal(result.blocks.blocks.map(({ text }) => text).join("").replace(/\s/g, ""), source.replace(/[-\s]/g, ""));
  }
});

test("formulas survive Markdown nesting and escapes", async () => {
  for (const source of [
    "so $x$ and $y$", "$$\na + b\n$$", "a\n**b $x^2$** c", "- a\n- $n$个", "# O $O(n)$",
    "costs \\$5, $x$", "$k\\%$ of it", "it is $$a$$ here", "> a\n> $x$", "$x_{i}*y_{j}$",
  ]) {
    const result = await load(source);
    assert.deepEqual(result.problems, [], source);
    assert.match(result.html, /<math /, source);
  }
});

test("a dollar sign alone is no formula", async () => {
  for (
    const source of [
      "$5 and $6", "$10k–$500k", "from $0.09/GB to $45", "$HOME/$USER", "$5到$6", "US$5 (or $6)", "**$35k** and **$40k**",
      "\\$a$", "`$x$`", "[a $5](b$c$d.md)", "$1, $2", "$5/$6", "+$500 → -$20", "$", "pid $$ here", "a $$$ b $$$", "<b title=\"$x$\">c</b>",
      "$A:$B", "$FOO和$BAR", "$x $", "$ x$", "$a$2", "**$A** or **$B**",
    ]
  ) {
    assert.doesNotMatch((await load(source)).html, /data-formula/, source);
  }
});

test("problems are in the order of the source, and count columns inside lists and quotes", async () => {
  const result = await load("> <b\n>  onclick=x>a</b> <T>\n\n- c\n\n  <div>\n  <i id=x>d</i></u>\n  </div>\n\n[e](data:x) ![](f)\n");
  assert.deepEqual(codes(result), [
    ["error", "unsafe-html", 1, 3],
    ["error", "unknown-element", 2, 20],
    ["information", "html-attribute", 7, 3],
    ["error", "stray-html", 7, 16],
    ["error", "unsafe-link", 10, 1],
    ["information", "image-without-alt", 10, 13],
  ]);
});
