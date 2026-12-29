import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { render } from "../src/entry.ts";
import { clientScript } from "../tools/client.ts";

const source = (start = 2) => `:::explore Lengths
~~~state
controls:
  scale: {kind: slider, label: Scale, min: 0, max: 5, start: ${start}, step: 1}
  fixed: {kind: toggle, label: Fixed, start: false}
  unit: {kind: choice, label: Unit, options: [mm, cm], start: mm}
values: {length: '6 / scale'}
data:
  points:
    range: {name: x, from: 1, to: 4}
    add: {size: 'x * scale'}
    where: 'x <= scale'
~~~
Length {{length}} {{unit}}.

~~~results
items: [{label: Length, value: length, digits: 1}]
~~~

~~~chart
title: Sizes
type: area
data: points
marker: scale
x: {column: x, label: Position}
y: [{column: size, label: Size (mm)}]
~~~
:::`;

const show = (s: string) => render(s, { lang: "en" });

test("publish the initial values, chart and table with row targets and no active controls", async () => {
  const { problems, html, blocks } = await show(source());
  assert.deepEqual(problems, []);
  assert.match(html, /<dd>3.0<\/dd>/);
  assert.match(html, /data-path="" d="M0 50L100 0"/);
  assert.match(html, /data-control="scale"[^>]* disabled/);
  assert.match(html, /data-target="row:2"><td>2<\/td><td>4/);
  assert.ok(blocks.blocks.some(b => b.targets.some(t => t.key === "row:2")));
  assert.match(html, /aria-live="polite"/);
  const fixed = await show(":::chart Samples {type=bar}\n| Set | N |\n|---|---|\n| A | 3 |\n:::");
  assert.deepEqual(fixed.problems, []);
  assert.match(fixed.html, /data-chart="bar"/);
  assert.doesNotMatch(fixed.html, /data-follows/);
  const bar = await show(source().replace("type: area", "type: bar"));
  assert.match(bar.html, /data-marker="" d="M50 0V100"/);
  const line = await show(source().replace("type: area", "type: line"));
  assert.match(line.html, /data-shade="" d=""/);
  assert.match(line.html, /data-marker="" d="M100 0V100"/);
});

test("round ticks, optional names, author precision and control placement", async () => {
  const s = source().replace(/(~~~results[^]*?~~~)\n\n(~~~chart[^]*?~~~)/, "$2\n\n$1").replace("type: area", "type: bar")
    .replace("title: Sizes", "title: Lengths").replace("marker: scale", "marker: scale\nmarkerLabel: Limit")
    .replace(", digits: 1", "").replace(", label: Position", "").replace(", label: Size (mm)", "")
    .replace("x * scale", "x * 12.9 - 17.4");
  const { html, problems } = await show(s);
  assert.deepEqual(problems, []);
  assert.match(html, /<dd>3<\/dd>/);
  assert.match(html, /data-marker-label[^>]*>Limit/);
  assert.match(html, /data-ticks=""[^]*?>-5<[^]*?>0<[^]*?>5<[^]*?>10</);
  assert.doesNotMatch(html, /<figcaption|>size</);
  assert.ok(html.indexOf("data-plot") < html.indexOf("data-controls"));
  assert.ok(html.indexOf("data-controls") < html.indexOf("<summary"));
  assert.ok(html.indexOf("<summary") < html.indexOf("data-results"));
  assert.equal(html.match(/data-controls=/g)?.length, 1);
  const moved = await show(s.replace("explore Lengths", "explore Lengths {controls=end}"));
  assert.ok(moved.html.indexOf("data-controls") > moved.html.indexOf("data-results"));
});

test("unavailable numbers, empty filters and invalid scopes", async () => {
  for (const s of [source(0), source().replace("6 / scale", "1e12 * 1e12")]) {
    const page = await show(s);
    assert.deepEqual(page.problems, []);
    assert.match(page.html, /<dd>Not available<\/dd>/);
    assert.doesNotMatch(page.html, /NaN|Infinity/);
  }
  assert.match((await show(source(0))).html, /data-empty="">No data/);
  assert.ok((await show("~~~state\n{}\n~~~")).problems.some(p => p.code === "outside-scope"));
  assert.ok((await show(":::explore Missing\nBody\n:::")).problems.some(p => p.code === "missing-state"));
  assert.ok((await show(source().replace("step: 1", "step: 3"))).problems.some(p => p.code === "off-step"));
  assert.ok((await show(source().replace("column: size", "column: siz"))).problems.some(p => p.code === "unknown-column"));
});

test("one frame updates the existing SVG and matches publishing, with host restore, print and disposal", async () => {
  const { html } = await show(source());
  const next = await show(source(3));
  const chromium = process.env["CHROMIUM"];
  assert.ok(chromium);
  const dir = await mkdtemp(join(tmpdir(), "explore-"));
  try {
    const page = join(dir, "index.html");
    await writeFile(page, `<!doctype html><main>${html}</main><aside>${next.html}</aside><output></output><script type="module">
      ${await clientScript(html)}
      const root = document.querySelector("main"), before = root.innerHTML;
      const find = selector => root.querySelector(selector);
      let saved;
      const store = {load: () => saved, save: (_, values) => saved = values};
      const frames = [];
      window.requestAnimationFrame = f => frames.push(f);
      const paint = () => frames.shift()();
      const stop = enhance(root, {}, store);
      paint();
      const path = find("[data-path]");
      const slider = find("input");
      const set = value => {
        slider.value = value;
        slider.dispatchEvent(new Event("input"));
      };
      set(0); paint();
      const checks = [find("dd").textContent === "Not available", find("[data-plot]").hidden];
      const summary = find("summary");
      checks.push(find("details").hidden, slider.compareDocumentPosition(summary) === Node.DOCUMENT_POSITION_FOLLOWING);
      set(4); set(3); paint();
      checks.push(frames.length === 0, path === find("[data-path]"), saved.scale === 3,
        find("[data-value]").textContent === "2", find("[aria-live]").textContent === "");
      for (const selector of ["svg", "tbody", "dl"]) {
        checks.push(find(selector).outerHTML === document.querySelector("aside " + selector).outerHTML);
      }
      checks.push(!find("details").hidden);
      root.dispatchEvent(new CustomEvent("place", {detail: {block: find("[data-chart]").dataset.block, target: "row:1"}}));
      checks.push(find("details").open);
      dispatchEvent(new Event("beforeprint"));
      checks.push(find("dd").textContent === "3.0", find("summary") === summary);
      dispatchEvent(new Event("afterprint"));
      checks.push(find("dd").textContent === "2.0");
      stop();
      checks.push(root.innerHTML === before);
      const end = enhance(root, {}, store);
      paint();
      checks.push(find("dd").textContent === "2.0");
      find("button").click(); paint();
      checks.push(saved.scale === 2, !find("[data-changed]"));
      end();
      document.querySelector("output").textContent = checks.map(Number).join("");
    </script>`);
    const { stdout } = await promisify(execFile)(chromium, [
      "--headless", "--no-sandbox", "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(page).href,
    ]);
    assert.equal(/<output>([^<]*)/.exec(stdout)?.[1], "1".repeat(21));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
