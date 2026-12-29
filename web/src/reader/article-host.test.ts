import { test } from "bun:test";
import assert from "node:assert/strict";
import { memoryStore } from "@/_store/store.domain.ts";
import { withDocument } from "@/testing/dom.ts";

test("a position that arrives just after the chapter is still restored", () =>
  withDocument(async () => {
    const { createArticleHost } = await import("./article-host.ts");
    let known: number | undefined;
    const saved: number[] = [];
    const host = createArticleHost({
      savedScroll: () => known,
      watchPosition: () => () => undefined,
      saveScroll: (_path, ratio) => void saved.push(ratio),
      openChapter: () => undefined,
      readAlong: { attach: () => () => undefined, following: memoryStore(false) },
    });
    const scroller = document.body.appendChild(document.createElement("div"));
    Object.defineProperty(scroller, "scrollHeight", { value: 5000 });
    Object.defineProperty(scroller, "clientHeight", { value: 1000 });
    const detach = host.mount({ html: "<p>text</p>", fences: [], path: "book/a.md", edition: { lang: "en", rendition: "text" }, narrated: false })(
      scroller,
    );
    assert.equal(scroller.scrollTop, 0);
    known = 0.5;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(scroller.scrollTop, 2000);
    assert.deepEqual(saved, [], "restoring is not reading");
    detach?.();
  }));
