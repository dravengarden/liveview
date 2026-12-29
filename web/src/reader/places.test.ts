import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "@/testing/dom.ts";
import { destination, remember, restorePlace, searchBlocks } from "./places.ts";

test("the same place reveals a folded search result, outline item and footnote", () =>
  withDocument(async () => {
    const root = document.body;
    root.innerHTML = '<details><summary>Map</summary><div hidden><p data-block="note" id="foot">East</p></div></details>';
    const fold = root.querySelector("details")!;
    const panel = root.querySelector("div")!;
    root.addEventListener("place", () => { panel.hidden = false; });
    for (const show of [() => searchBlocks(root, "east"), () => destination(root, "note"), () => destination(root, "foot")]) {
      fold.open = false;
      panel.hidden = true;
      assert.equal(show(), root.querySelector("p"));
      assert.ok(fold.open && !panel.hidden);
    }
  }));

test("convert a scroll share once and follow the nearest surviving block after an edit", () =>
  withDocument(async () => {
    const root = document.body;
    const blocks = ["a", "b", "c"].map((id, i) => {
      const el = root.appendChild(document.createElement("p"));
      el.dataset["block"] = id;
      el.getBoundingClientRect = () => new DOMRect(0, i * 100 - root.scrollTop, 400, 100);
      return el;
    });
    root.scrollTop = 113;
    remember(root, root, "position", 0.4);
    root.scrollTop = 0;
    assert.equal(restorePlace(root, root, "position", 0.4), true);
    assert.equal(root.scrollTop, 113);
    blocks[1]!.remove();
    blocks[0]!.remove();
    assert.equal(restorePlace(root, root, "position", 0.4), true);
    assert.equal(root.scrollTop, 200);
    assert.equal(restorePlace(root, root, "position", 0.5), false);
  }));

test("staged blocks remain searchable and restore the published math before printing", () =>
  withDocument(async () => {
    const { paintChapter, stageBlocks } = await import("./paint.ts");
    const page = document.createDocumentFragment();
    for (let i = 0; i < 60; i++) {
      const block = document.createElement("p");
      block.dataset["block"] = String(i);
      block.innerHTML = `Input ${i} <span data-formula><span class="katex"><math><annotation>x_${i}</annotation></math></span></span>`;
      page.append(block);
    }
    const last = page.lastElementChild!;
    stageBlocks(page);
    const root = document.body;
    root.append(page);
    const stop = paintChapter(root, root);
    try {
      assert.equal(root.querySelectorAll("[data-block]").length, 60);
      assert.equal(last.querySelector('[role="math"]')?.textContent, "x_59");
      assert.equal(searchBlocks(root, "Input 59"), last);
      assert.ok(last.querySelector("math"));
      assert.ok(root.querySelector("[data-paint]"));
      window.dispatchEvent(new Event("beforeprint"));
      assert.equal(root.querySelectorAll("math").length, 60);
      assert.equal(root.querySelector("[data-paint]"), null);
    } finally {
      stop();
    }
  }));

test("a missing picture reserves its aspect ratio and keeps safe readable alt text", async () => {
  const { localImages } = await import("./published.ts");
  const html = localImages('<img src="lake.jpg" alt="Blue &amp; &lt;green&gt;">',
    new Map([["lake.jpg", { url: "", width: 640, height: 320 }]]));
  assert.doesNotMatch(html, /src=|<img/);
  assert.match(html, /aspect-ratio:640 \/ 320/);
  assert.match(html, />Blue &amp; &lt;green&gt;<\/span>/);
});
