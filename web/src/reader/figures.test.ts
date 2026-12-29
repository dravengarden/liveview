import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "@/testing/dom.ts";
import { createChapterImages, wireFigures } from "./figures.ts";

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

    const { gallery } = wireFigures(body, "book/chapter.md", createChapterImages(), () => {});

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

test("an image of a downloaded chapter comes from this device, without a request", () =>
  withDocument(async () => {
    const { startDevice } = await import("@/replica/testing/device.ts");
    const { bookFiles, withLists } = await import("@/replica/testing/library.ts");
    const device = await startDevice();
    const stored: Blob[] = [];
    URL.createObjectURL = (blob) => `blob:reader/${stored.push(blob as Blob)}`;
    URL.revokeObjectURL = () => undefined;
    try {
      await device.fill("root-1", withLists("root-1", bookFiles("harbour", { "01.md": { text: "Tide." } })));
      device.server.cut = true;
      device.server.calls.length = 0;
      const body = document.createElement("div");
      body.innerHTML = '<p><img src="img/map.svg#only-dark"><img src="img/none.png"></p>';
      const images = createChapterImages({ lang: "en", rendition: "text" });
      const { gallery } = wireFigures(body, "harbour/01.md", images, () => {});
      await new Promise((resolve) => setTimeout(resolve, 10));
      const [map, none] = body.querySelectorAll("img");
      assert.equal(map?.getAttribute("src"), "blob:reader/1#only-dark");
      assert.equal(gallery[0]?.src, "blob:reader/1#only-dark");
      assert.equal(stored[0]?.type, "image/svg+xml");
      // What the library does not list is still the server's to answer.
      assert.equal(none?.getAttribute("src"), "/api/raw?path=harbour%2Fimg%2Fnone.png");
      assert.deepEqual(device.server.calls, []);
      images.dispose();
    } finally {
      await device.close();
    }
  }));

test("an image at a path that only another tab knows of comes from this device", () =>
  withDocument(async () => {
    const { startDevice } = await import("@/replica/testing/device.ts");
    const { bookFiles, imageFile, withLists } = await import("@/replica/testing/library.ts");
    const { adoptPathIndex, allPathRecords, indexedRoot } = await import("@/replica/path-index.ts");
    const device = await startDevice();
    const stored: Blob[] = [];
    URL.createObjectURL = (blob) => `blob:reader/${stored.push(blob as Blob)}`;
    URL.revokeObjectURL = () => undefined;
    try {
      const book = bookFiles("harbour", { "01.md": { text: "Tide." } });
      await device.fill("root-1", withLists("root-1", book));
      const older = allPathRecords();
      const root = indexedRoot();
      await device.fill("root-2", withLists("root-2", [...book, imageFile("harbour", "img/new.png", "new")]));
      // This tab still has the index it had before the other one's update.
      adoptPathIndex(older, root);
      device.server.cut = true;
      const body = document.createElement("div");
      // Shown in another edition than the one that has the file.
      body.innerHTML = '<p><img src="img/new.png"><img src="img/none.png"></p>';
      const images = createChapterImages({ lang: "fr", rendition: "text" });
      wireFigures(body, "harbour/01.md", images, () => {});
      await new Promise((resolve) => setTimeout(resolve, 20));
      const [added, none] = body.querySelectorAll("img");
      assert.equal(added?.getAttribute("src"), "blob:reader/1");
      assert.equal(await stored[0]?.text(), "new");
      assert.equal(none?.getAttribute("src"), "/api/raw?path=harbour%2Fimg%2Fnone.png");
      images.dispose();
    } finally {
      await device.close();
    }
  }));
