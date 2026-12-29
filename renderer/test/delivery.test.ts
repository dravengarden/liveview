import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFragment, serialize } from "parse5";
import { render } from "../src/entry.ts";
import { stylesFor } from "../src/styles/entry.ts";

test("plain names are silent and code labels use the spelling or canonical name", async () => {
  const langs = ["text", "txt", "Plain", "plaintext", "", "sh", "bash", "sshd-config", "invented"];
  const source = langs.map(name => "```" + name + "\nvalue\n```").join("\n\n");
  const result = await render(source, { lang: "en", codeLabels: { shellscript: "terminal", bash: "<B>", "": "sample" } });
  assert.deepEqual(result.problems.map(p => [p.code,p.line]), [["unknown-language",33]]);
  assert.match(result.html, /<span>terminal<\/span>/);
  assert.match(result.html, /<span>sample<\/span>/);
  assert.match(result.html, /<span>&lt;B&gt;<\/span>/);
  assert.match(result.html, /<span>SSH config<\/span>/);
  assert.deepEqual(result.blocks, (await render(source, { lang: "en" })).blocks);
});

test("lean HTML keeps the DOM, targets, block records and all non-location attributes", async () => {
  const source = "# Title\n\n- A[^x]\n\n:::fold Open\n\n```sh {1}\necho ok\n```\n:::\n\n[^x]: Description.";
  const normal = await render(source, { lang: "en" });
  const lean = await render(source, { lang: "en", sourceLines: false, compact: true });
  assert.deepEqual(normal.problems, []);
  assert.deepEqual(normal.blocks, lean.blocks);
  assert.doesNotMatch(lean.html, /data-(?:line|sourcepos)=/);
  assert.equal(serialize(parseFragment(lean.html)), serialize(parseFragment(normal.html.replace(/ data-(?:line|sourcepos)="[^"]*"/g, ""))));
  assert.ok(lean.html.length < normal.html.length);
  assert.deepEqual(stylesFor(lean.html), stylesFor(normal.html));
  assert.deepEqual(stylesFor(lean.html, "none"), []);
  assert.deepEqual(stylesFor(lean.html, "base"), ["liveview-renderer/base/core.css"]);
  assert.deepEqual(stylesFor(lean.html).map(path => path.split("/").at(-1)), ["core.css","core.css","inter.css","parts.css"]);
});

test("component styles preserve import order and include dependencies only once", () => {
  const html = '<section data-component=walkthrough@1 data-slot=body><figure data-component="diagram@1"></figure></section>'.repeat(2);
  assert.deepEqual(stylesFor(html).map(path => path.replace("liveview-renderer/","")), [
    "base/core.css","base/diagram.css","theme/core.css","fonts/inter.css","theme/parts.css",
    "theme/diagram.css","theme/steps.css","theme/walkthrough.css",
  ]);
  assert.deepEqual(stylesFor("<p>Ordinary</p>").length, 3);
});

test("static callouts and steps select their own styles", async () => {
  const page = await render("> [!NOTE]\n> Here.\n\n:::steps\n:::step First\nA\n:::step Last\nB\n:::", { lang: "en", compact: true });
  assert.deepEqual(page.problems, []);
  const sheets = stylesFor(page.html);
  for (const name of ["parts", "callout", "steps"]) assert.ok(sheets.includes("liveview-renderer/theme/" + name + ".css"));
  assert.ok(!sheets.includes("liveview-renderer/theme/tabs.css"));
});
