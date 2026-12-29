import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../src/entry.ts";
import { clientScript } from "../tools/client.ts";

const source = ":::figure\n![Slope](slope.png)\n\nA **steep** climb.\n:::";
const lang = "en";

test("figures reserve space, use host addresses and read alternative text before captions", async () => {
  const files = { "slope.png": { hash: "content", src: "blob:local", width: 800, height: 600 } };
  const page = await render(source, { files, lang });
  assert.deepEqual(page.problems, []);
  assert.deepEqual(page.resources, [{ path: "slope.png", hash: "content" }]);
  assert.match(page.html, /<img src="blob:local" alt="Slope" width="800" height="600"/);
  assert.match(page.html, /<figcaption data-slot="caption"><p .*<strong>steep<\/strong>/);
  assert.deepEqual(page.blocks.blocks.map(b => b.text), ["", "Slope", "A steep climb."]);
  const missing = await render(source, { files: {}, lang });
  assert.deepEqual(missing.problems.map(p => [p.code, p.line]), [["missing-file", 2]]);
  assert.doesNotMatch(missing.html, /<img/);
  assert.match(missing.html, /data-missing="">Slope/);
  assert.deepEqual(missing.blocks, page.blocks);
  const empty = await render(source.replace("Slope", ""), { lang });
  assert.ok(empty.problems.some(p => p.code === "missing-alt" && p.line === 2));
  const script = Buffer.from((await clientScript(page.html)).split("base64,")[1]!.split('"')[0]!, "base64").toString();
  assert.doesNotMatch(script, /data-on|dg-open|tablist|mermaid|shiki/i);
});

test("a diagram keeps its own viewer in a captioned figure", async () => {
  const page = await render(":::figure\n~~~mermaid\nflowchart LR\n  A --> B\n~~~\n\nCaption\n:::", { lang });
  assert.deepEqual(page.problems, []);
  assert.match(page.html, /data-component="diagram@1"/);
  assert.equal(page.blocks.blocks.at(-1)?.text, "Caption");
});

const listing = [
  ":::listing Accumulate", '~~~js title="sum.js" {2}', "let sum = 0", "sum += 1", "~~~",
  ":::at 1", "Initialize.", ":::at {lines=1-2}", "Add.", ":::",
].join("\n");

test("one listing retains the original code, highlights, title and line targets", async () => {
  const page = await render(listing, { lang });
  assert.deepEqual(page.problems, []);
  assert.equal(page.html.match(/<pre /g)?.length, 1);
  assert.match(page.html, /sum\.js/);
  assert.match(page.html, /data-target="line:2" data-marked/);
  assert.deepEqual(page.blocks.blocks.map(b => b.spoken ?? b.text), ["Accumulate", "", "Line 1", "Initialize.", "Lines 1-2", "Add."]);
  const bare = await render(listing.split("\n").slice(1, 5).join("\n"), { lang });
  assert.equal(page.blocks.blocks[1]?.id, bare.blocks.blocks[0]?.id);
  const bad = await render(listing.replace("at 1", "at 0").replace("1-2", "1-3"), { lang });
  assert.deepEqual(bad.problems.map(p => [p.code, p.line]), [["unknown-line", 6], ["unknown-line", 8]]);
});

test("walkthroughs can refer to an annotated listing", async () => {
  const walk = ":::walkthrough Example\n" + listing + "\n:::step Start {on=1}\nFirst.\n:::step Finish {on=2}\nLast.\n:::";
  assert.deepEqual((await render(walk, { lang })).problems, []);
  const bad = await render(walk.replace("on=2", "on=3"), { lang });
  assert.deepEqual(bad.problems.map(p => [p.code, p.line]), [["unknown-line", 14]]);
});
