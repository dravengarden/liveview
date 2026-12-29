import assert from "node:assert/strict";
import { test } from "node:test";
import { isSafeAddress } from "../src/core/address.domain.ts";
import { render } from "../src/entry.ts";

/** The page without the attributes that every block has. */
async function html(source: string, lang = "en"): Promise<string> {
  const result = await render(source, { lang });
  assert.deepEqual(result.problems, []);
  return result.html.replace(/ data-(?:block|kind|line|sourcepos)="[^"]*"/g, "");
}

test("inline units", async () => {
  assert.equal(
    await html("*a* **b** ~~c~~ `<d>` & e\\\nf"),
    "<p><em>a</em> <strong>b</strong> <del>c</del> <code>&lt;d&gt;</code> &amp; e<br/>\nf</p>",
  );
});

test("emphasis works beside Chinese punctuation, and one tilde is a character", async () => {
  assert.equal(await html("**先折好。**再走", "zh"), "<p><strong>先折好。</strong>再走</p>");
  assert.equal(await html("~~钢笔。~~铅笔", "zh"), "<p><del>钢笔。</del>铅笔</p>");
  assert.equal(await html("from ~5 to ~8"), "<p>from ~5 to ~8</p>");
});

test("links keep their address, title and definition", async () => {
  assert.equal(
    await html('[a](b.md#c "d") [e][f]\n\n[f]: /first\n[f]: /second\n'),
    '<p><a href="b.md#c" title="d">a</a> <a href="/first">e</a></p>',
  );
  assert.equal(
    await html("[尺](指南.md#比例)"),
    '<p><a href="%E6%8C%87%E5%8D%97.md#%E6%AF%94%E4%BE%8B">尺</a></p>',
  );
  assert.equal(
    await html("www.example.com and a@example.com"),
    '<p><a href="http://www.example.com">www.example.com</a> and <a href="mailto:a@example.com">a@example.com</a></p>',
  );
});

test("a link that could run a script loses its address and is an error", async () => {
  for (
    const address of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "java&#x0A;script:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "file:///etc",
    ]
  ) {
    const { html: page, problems } = await render(`ok\n\n[a](<${address}>)`, { lang: "en" });
    assert.ok(!page.includes("href"), address);
    assert.ok(page.endsWith(">a</p>"), address);
    assert.deepEqual(problems.map(({ level, code, line }) => [level, code, line]), [
      ["error", "unsafe-link", 3],
    ]);
  }
});

test("an address is judged the way a browser reads it", () => {
  for (const address of ["a.md", "#a", "/a", "../a?b=c:d", "10:30.md", "HTTPS://example.com", "mailto:a@example.com", "tel:1", ""]) {
    assert.ok(isSafeAddress(address), address);
  }
  for (const address of ["\u0001javascript:x", " javascript:x", "java\tscript:x", "blob:x"]) {
    assert.ok(!isSafeAddress(address), address);
  }
});

test("a list without blank lines holds text, and one with them holds paragraphs", async () => {
  assert.equal(
    await html("- a\n  - b\n- c"),
    "<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>",
  );
  assert.equal(await html("3. a\n\n4. b"), '<ol start="3"><li><p>a</p></li><li><p>b</p></li></ol>');
  assert.equal(await html("1. a\n1. b"), "<ol><li>a</li><li>b</li></ol>");
});

test("a task says its state in the document's language", async () => {
  assert.equal(
    await html("- [x] a\n- [ ] b"),
    '<ul><li data-task="done"><input type="checkbox" disabled="" aria-label="Done" checked=""/>a</li>' +
      '<li data-task="open"><input type="checkbox" disabled="" aria-label="To do"/>b</li></ul>',
  );
  assert.match(await html("- [x] 甲", "zh-CN"), /aria-label="已完成"/);
});

test("headings get the anchors that GitHub gives them", async () => {
  const { html: page, outline, title } = await render(
    "Intro\n\n# A `b`: \"c\" d!\n\n## 出发，之前\n\n## 出发，之前\n\n> ## Quoted\n\n## ！",
    { lang: "en" },
  );
  assert.equal(title, "A b: “c” d!");
  assert.deepEqual(outline.map(({ depth, anchor }) => [depth, anchor]), [
    [1, "a-b-c-d"],
    [2, "出发之前"],
    [2, "出发之前-1"],
  ]);
  assert.match(page, /<h2 id="quoted"/);
  assert.match(page, /<h2 data-block="[^"]+" data-kind="prose" data-line="11"/);
});

test("what cannot be shown yet stays readable and is an error", async () => {
  const { html: page, problems } = await render(
    'a <b>"c"</b>\n\n```js\nd("e")\n```\n\n![f](g.png)\n',
    { lang: "en" },
  );
  assert.deepEqual(problems.map(({ level, code, line }) => [level, code, line]), [
    ["error", "unsupported", 1],
    ["error", "unsupported", 1],
    ["error", "unsupported", 3],
    ["error", "unsupported", 7],
  ]);
  assert.ok(page.includes("d(&quot;e&quot;)") && page.includes("![f](g.png)"));
  assert.ok(!page.includes("<b>"));
});

test("an empty document is an empty page", async () => {
  const { html: page, blocks, title, outline } = await render("", { lang: "en" });
  assert.deepEqual([page, blocks.blocks, title, outline], ["", [], null, []]);
});
