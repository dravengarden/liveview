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

/** Mermaid as far as the reader depends on it: it marks an element before it
 *  reads the source, empties it while it draws, and rejects after the last one.
 *  With `suppressErrorRendering` it takes its own error graphic away again. */
function fakeMermaid(rejects: (source: string) => boolean): NonNullable<Window["mermaid"]> {
  let config: Record<string, unknown> = {};
  return {
    initialize: (next) => {
      config = next;
    },
    run: async ({ nodes }) => {
      let failed = false;
      for (const node of Array.from(nodes)) {
        if (node.getAttribute("data-processed")) continue;
        node.setAttribute("data-processed", "true");
        const source = node.textContent ?? "";
        node.innerHTML = "";
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (!rejects(source)) node.innerHTML = `<svg data-theme="${String(config["theme"])}"></svg>`;
        else {
          failed = true;
          if (config["suppressErrorRendering"] !== true) node.innerHTML = "<svg>error</svg>";
        }
      }
      if (failed) throw new Error("Parse error");
    },
  };
}

test("a diagram that Mermaid rejects shows its source and costs the others nothing", () =>
  withDocument(async () => {
    const { enrichArticle, followRootTheme } = await import("./enrich.ts");
    const append = document.head.appendChild.bind(document.head);
    document.head.appendChild = ((node: HTMLElement) => {
      if (node.tagName !== "SCRIPT") return append(node);
      node.dispatchEvent(new Event("load"));
      return node;
    }) as typeof document.head.appendChild;
    window.mermaid = fakeMermaid((source) => source.startsWith("tide"));
    const wait = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));
    const container = document.createElement("div");
    const diagram = (source: string): string => `<pre lang="mermaid"><code>${source}</code></pre>`;
    container.innerHTML = diagram("graph TD; A") + diagram("tide &lt;high&gt;") + diagram("graph TD; B");
    document.body.append(container);
    let told = 0;
    const drawn = (): void => void told++;
    const shown = (): (string | null | undefined)[] =>
      [...container.querySelectorAll(".mermaid")].map((div) =>
        div.querySelector("svg")?.getAttribute("data-theme") ??
          div.querySelector("pre > code")?.textContent
      );

    enrichArticle(container, drawn);
    await wait();
    assert.deepEqual(shown(), ["default", "tide <high>", "default"]);
    assert.equal(told, 1, "zoom and label contrast follow");

    const stop = followRootTheme(container, drawn);
    document.documentElement.dataset["colorScheme"] = "dark";
    await wait();
    assert.deepEqual(shown(), ["dark", "tide <high>", "dark"]);
    assert.equal(told, 2);

    // Back and forth, faster than the diagrams are drawn.
    document.documentElement.dataset["colorScheme"] = "light";
    await new Promise((resolve) => setTimeout(resolve, 1));
    document.documentElement.dataset["colorScheme"] = "dark";
    await wait();
    assert.deepEqual(shown(), ["dark", "tide <high>", "dark"]);
    stop();
  }));
