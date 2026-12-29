import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../src/entry.ts";
import { previewPage } from "../tools/preview-page.ts";

test("the page shows the document and its problems, and loads nothing", async () => {
  const page = await previewPage(await render("# a < b\n\n![c](d.png)\n\n[e](javascript:f)", { lang: 'e"n' }), { images: new Map([["d.png", "data:,x"]]) });
  assert.ok(page.includes("<title>a &lt; b</title>"));
  assert.ok(page.includes('<html lang="e&quot;n"'));
  assert.ok(page.includes("error, line 5, column 1"));
  assert.ok(page.includes('<img src="data:,x" alt="c"'));
  assert.doesNotMatch(page, /<link|@import|\ssrc="(?!data:)|https?:/);
});
