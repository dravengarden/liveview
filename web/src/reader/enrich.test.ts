import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "@/testing/dom.ts";

// Each diagram lays the whole chapter out again while it is drawn. In the frame
// that first shows the text, that kept a long chapter blank for up to a second.
test("a chapter's text is painted before its diagrams are drawn", () =>
  withDocument(async () => {
    const { enrichArticle } = await import("./enrich.ts");
    const frames: FrameRequestCallback[] = [];
    window.requestAnimationFrame = globalThis.requestAnimationFrame = (cb) => frames.push(cb);
    // The library is already loaded: its script "arrives" at once.
    const append = document.head.appendChild.bind(document.head);
    document.head.appendChild = ((node: HTMLElement) => {
      if (node.tagName !== "SCRIPT") return append(node);
      node.dispatchEvent(new Event("load"));
      return node;
    }) as typeof document.head.appendChild;
    let drawn = 0;
    window.mermaid = {
      initialize: () => {},
      run: ({ nodes }) => {
        drawn += nodes.length;
        return Promise.resolve();
      },
    };
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

    const container = document.createElement("div");
    container.innerHTML = `<p>Text</p><pre lang="mermaid"><code>graph TD; A-->B</code></pre>`;
    document.body.append(container);
    let told = 0;
    enrichArticle(container, () => {
      told += 1;
    });
    await settle();

    assert.equal(drawn, 0, "drawn before a frame showed the text");
    assert.equal(container.querySelectorAll(".lv-diagram-loading").length, 1);

    for (const frame of frames.splice(0)) frame(performance.now());
    await settle();

    assert.equal(drawn, 1);
    assert.equal(told, 1);
    assert.equal(container.querySelectorAll(".mermaid").length, 1);
  }));
