import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { blockDigest } from "../src/contract/entry.ts";
import { mathResources, render, renderTree, toHtml } from "../src/entry.ts";
import { previewPage } from "../tools/preview-page.ts";

const load = (source: string) => render(source, { lang: "en" });

test("the hash includes TeX at settled UTF-16 positions, even beside literal U+FFFC", async () => {
  const source = "🌱  \uFFFC  **$a'$**\n$x < y$";
  const { html, blocks } = await load(source);
  const text = "🌱 \uFFFC \uFFFC \uFFFC";
  const formulas = [{ at: 5, tex: "a'" }, { at: 7, tex: "x < y" }];
  assert.equal(blocks.blocks[0]?.text, text);
  assert.deepEqual(blocks.blocks[0]?.formulas, formulas);
  assert.equal(blocks.blocks[0]?.id, blockDigest("prose", text, formulas));
  assert.match(html, /<annotation encoding="application\/x-tex">x &lt; y<\/annotation>/);
  assert.equal(toHtml((await renderTree(source, { lang: "en" })).tree), html);
});

test("only table cells remove the Markdown pipe escape", async () => {
  const { blocks } = await load("| $a$ | b |\n| - | - |\n| 2 | **$x\\|y$** |\n\n$x\\|y$");
  assert.deepEqual(blocks.blocks[0]?.formulas, [{ at: 0, tex: "a" }, { at: 6, tex: "x|y" }]);
  assert.deepEqual(blocks.blocks[1]?.formulas, [{ at: 0, tex: "x\\|y" }]);
  assert.equal((await load("$3 \\times 4 = $ **12**")).blocks.blocks[0]?.text, "\uFFFC 12");
});

test("display fences can share lines with TeX and never swallow the next paragraph", async () => {
  const { blocks, html } = await load("a\n$$x=1\n+2$$  \nb\n\n> $$\n> x\n> $$\n\n$$lost\n\nstill here");
  assert.deepEqual(blocks.blocks.map(({ kind, line, text }) => [kind, line, text]), [
    ["prose", 1, "a"], ["math", 2, "x=1\n+2"], ["prose", 4, "b"], ["math", 6, "x"],
    ["prose", 10, "$$lost"], ["prose", 12, "still here"],
  ]);
  assert.match(html, /data-kind="math"[^>]*data-scroll="" tabindex="0"/);
  assert.match(html, /display="block"/);
});

test("errors keep the escaped source, location and block, without sharing macros", async () => {
  const { problems, html } = await load("---\nk: v\n---\n> a $\\bad{<b>}$\n\n$$\\bad{x}$$");
  assert.deepEqual(problems.map(({ code, level, line, column }) => [code, level, line, column]), [
    ["invalid-formula", "error", 4, 5], ["invalid-formula", "error", 6, 1],
  ]);
  assert.match(problems[0]?.message ?? "", /Undefined control sequence/);
  assert.ok(html.includes("$\\bad{&lt;b&gt;}$"));
  assert.ok(html.includes("$$\\bad{x}$$"));
  assert.equal((await load("$\\gdef\\mine{x}$ $\\mine$")).problems.length, 1);
  assert.doesNotMatch((await load("$\\href{https://example.org}{x}$")).html, /<a /);
});

test("the package lists every font and previews embed them offline", async () => {
  const css = await readFile(new URL(import.meta.resolve(mathResources[0])), "utf8");
  const paths = [...css.matchAll(/url\(([^)]+)\)/g)].map((match) => "katex/dist/" + match[1]);
  assert.deepEqual(paths.sort(), mathResources.slice(1).sort());
  const result = await load("$x$");
  assert.deepEqual(result.resources, []);
  const page = await previewPage(result);
  assert.match(page, /data:font\/woff2;base64,d09GMg/);
  assert.doesNotMatch(page, /url\((?!data:)|@import/);
  assert.doesNotMatch(await previewPage(await load("plain")), /KaTeX/);
});

test("inline HTML code shows literal math, including otherwise unreadable TeX", async () => {
  const result = await load("Try <code>$\\bad$</code> or `$x$`.");
  assert.deepEqual(result.problems, []);
  assert.equal(result.blocks.blocks[0]?.text, "Try $\\bad$ or $x$.");
});

test("operators, punctuation, degrees, combining marks and units can end a formula", async () => {
  for (const tex of ["r^-", "q,", "7°", "z\u0302", "8万", "3亿", "=", "-", ">", "a.", "p?"]) {
    const page = await load(`A $${tex}$ here.`);
    assert.deepEqual(page.problems, [], tex);
    assert.equal(page.blocks.blocks[0]?.text, "A \uFFFC here.");
    assert.deepEqual(page.blocks.blocks[0]?.formulas, [{ at: 2, tex }]);
  }
  for (const literal of ["$A–$B", "$A-$B", "$5-$6", "$HOME/$USER", "$5 and $6", "$FOO=$BAR"]) {
    assert.equal((await load(literal)).blocks.blocks[0]?.text, literal);
  }
});
