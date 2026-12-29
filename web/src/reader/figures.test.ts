import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "@/testing/dom.ts";
import { createSessionImages, wireFigures } from "./figures.ts";

// Reading layout after a write lays the whole chapter out again. One such read
// per diagram froze a long chapter for several hundred milliseconds as it opened.
test("every diagram is measured before the first one is resized", () =>
  withDocument(async () => {
    const body = document.createElement("div");
    body.innerHTML = [400, 2000, 600].map((width) =>
      `<div class="mermaid"><svg viewBox="0 0 ${width} 100">` +
      `<text style="font-size: 18px">A</text></svg></div>`
    ).join("");
    document.body.append(body);
    const svgs = [...body.querySelectorAll("svg")];
    const steps: string[] = [];
    Object.defineProperty(body, "clientWidth", {
      get: () => {
        steps.push("measure");
        return 424;
      },
    });
    for (const [i, svg] of svgs.entries()) {
      // happy-dom has no SVG geometry.
      const width = Number(svg.getAttribute("viewBox")!.split(" ")[2]);
      Object.defineProperty(svg, "viewBox", { value: { baseVal: { width, height: 100 } } });
      const observed = svg.style;
      Object.defineProperty(svg, "style", {
        value: new Proxy(observed, {
          set: (style, key, value) => {
            if (key === "width") steps.push(`resize ${i}`);
            return Reflect.set(style, key, value);
          },
        }),
      });
    }

    const { gallery } = wireFigures(body, "book/chapter.md", createSessionImages(), () => {});

    assert.deepEqual(steps, [
      "measure",
      "measure",
      "measure",
      "resize 0",
      "resize 1",
      "resize 2",
    ]);
    // Narrow diagrams keep their size, wide ones shrink until the label is 9px.
    assert.deepEqual(
      svgs.map((svg) => svg.style.width),
      [400, 1000, 400].map((px) => `calc(${px}px * var(--lv-chart-scale, 1))`),
    );
    assert.equal(gallery.length, 3);
    assert.equal(body.querySelectorAll(".lv-diagram-scroll > .mermaid").length, 3);
  }));
