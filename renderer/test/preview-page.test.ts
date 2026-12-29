import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../src/entry.ts";
import { previewPage } from "../tools/preview-page.ts";

test("the page shows the document and its problems, and loads nothing", async () => {
  const page = await previewPage(await render("# a < b\n\n![c](d.png)", { lang: 'e"n' }));
  assert.ok(page.includes("<title>a &lt; b</title>"));
  assert.ok(page.includes('<html lang="e&quot;n"'));
  assert.ok(page.includes("error, line 3"));
  assert.doesNotMatch(page, /<link|@import|\ssrc=|https?:/);
});
