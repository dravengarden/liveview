import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import { render } from "../src/entry.ts";

test("endnotes follow first use, link back to each call and name the calling blocks", async () => {
  const source = [
    "Start[^B] and again[^b].", "", "Then[^one] and once more[^b].", "",
    "[^one]: Last.", "", "[^b]: First *note*.", "", "    - Red", "    - Blue",
    "", "    ```txt", "    example", "    ```",
  ].join("\n");
  const first = await render(source, { lang: "en", namespace: "first" });
  const next = await render(source, { lang: "zh-CN", namespace: "next" });
  assert.deepEqual(first.problems, []);
  const { document } = new Window();
  document.body.innerHTML = first.html + next.html;
  const refs = document.querySelectorAll('a[role="doc-noteref"]');
  assert.equal(refs.length, 8);
  assert.equal(new Set([...refs].map(a => a.id)).size, 8);
  for (const ref of refs) {
    const note = document.getElementById(ref.getAttribute("href")!.slice(1))!;
    assert.ok(note.querySelector(`a[role="doc-backlink"][href="#${ref.id}"]`));
  }
  assert.equal(document.querySelectorAll('[role="doc-endnotes"] > ol > li').length, 4);
  assert.equal(refs[0]!.getAttribute("aria-label"), "Footnote 1");
  assert.equal(refs[4]!.getAttribute("aria-label"), "脚注 1");
  assert.match(next.html, /aria-label="返回引用 1.2"/);
  assert.match(first.html, /First <em>note<\/em>/);
  const [a,b,...notes] = first.blocks.blocks;
  assert.deepEqual(notes.map(n => n.text), ["First note.", "Red", "Blue", "example", "Last."]);
  assert.deepEqual(notes.map(n => n.footnote), [1, 1, 1, 1, 2]);
  assert.deepEqual(a!.footnoteCalls, [{ number: 1, at: 5 }, { number: 1, at: 16 }]);
  assert.deepEqual(b!.footnoteCalls?.map(c => c.number), [2, 1]);
  assert.deepEqual(first.blocks.blocks, next.blocks.blocks);
});

test("notes use source lines and Markdown contexts", async () => {
  const source = [
    "---", "title: Draft", "---", "", "Missing[^why]", "", "[^other]: Unused.", "",
    "Escaped \\[^x] and `[^x]`", "", "```text", "[^x]: literal", "```",
  ].join("\n");
  const page = await render(source, { lang: "en" });
  assert.deepEqual(page.problems.map(p => [p.code,p.line,p.column,p.level]), [
    ["missing-footnote",5,8,"error"], ["unused-footnote",7,1,"information"],
  ]);
  assert.match(page.html, /Missing\[\^why\]/);
  assert.doesNotMatch(page.html, /doc-endnotes/);
});

test("a note can call another note or itself without recursion", async () => {
  const { html, blocks, problems } = await render("A[^x]\n\n[^x]: One[^y]\n[^y]: Two[^x]", { lang: "en" });
  assert.deepEqual(problems, []);
  assert.equal(html.match(/role="doc-backlink"/g)?.length, 3);
  assert.deepEqual(blocks.blocks.map(b => b.footnoteCalls?.[0]?.number), [1, 2, 1]);
});

test("multi-digit references preserve table and formula offsets and links remain separate", async () => {
  const ids = Array.from({ length: 10 }, (_, i) => "[^" + (i + 1) + "]");
  const source = [
    ids.slice(0, 9).join(" "), "", "A | B", "---|---", "🍊[^10] $x$ | [Read[^1]](page.md)", "",
    ...ids.map(id => id + ": Words."),
  ].join("\n");
  const page = await render(source, { lang: "en" });
  assert.deepEqual(page.problems, []);
  const table = page.blocks.blocks[1]!;
  assert.equal(table.text, "A\tB\n🍊10 \uFFFC\tRead1");
  assert.deepEqual(table.formulas, [{ at: 9, tex: "x" }]);
  assert.deepEqual(table.footnoteCalls, [{ number: 10, at: 6 }, { number: 1, at: 15 }]);
  assert.match(page.html, /<a href="page.md">Read<\/a><sup><a /);
});
