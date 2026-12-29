// The stylesheets in a real browser: what wins, and what is left without a theme.
// The development shell sets CHROMIUM.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { render } from "../src/entry.ts";

const chromium = process.env["CHROMIUM"];
const styles = new URL("../src/styles/", import.meta.url);
let folder = "";

before(async () => {
  folder = await mkdtemp(join(tmpdir(), "liveview-renderer-"));
});
after(() => rm(folder, { recursive: true, force: true }));

interface Case {
  readonly css: string;
  readonly source: string;
  /** Runs in the page, 390 pixels wide. It returns what the test compares. */
  readonly measure: string;
}

/** Shows each case in a frame as wide as a phone. */
async function measure(cases: Readonly<Record<string, Case>>): Promise<Readonly<Record<string, unknown>>> {
  assert.ok(chromium, "run this through `nix develop`, which sets CHROMIUM");
  const frames = await Promise.all(Object.entries(cases).map(async ([name, { css, source, measure }]) => {
    const { html } = await render(source, { lang: "en" });
    const page = `<!doctype html><style>body{margin:0}${css}</style><main class="doc">${html}</main>` +
      `<script>const css = (s, p) => getComputedStyle(document.querySelector(s)).getPropertyValue(p);` +
      `parent.postMessage([${JSON.stringify(name)}, (() => { ${measure} })()], "*")</script>`;
    return `<iframe width="390" height="800" srcdoc="${page.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe>`;
  }));
  const file = join(folder, "page.html");
  await writeFile(
    file,
    `<!doctype html><pre id="out"></pre><script>const all = {}; onmessage = ({ data: [name, value] }) => { all[name] = value; ` +
      `out.textContent = JSON.stringify(all); };</script>${frames.join("")}`,
  );
  const { stdout } = await promisify(execFile)(chromium, [
    "--headless", "--no-sandbox", "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(file).href,
  ], { maxBuffer: 1 << 26 });
  const out = /<pre id="out">([^<]*)/.exec(stdout)?.[1] ?? "";
  return JSON.parse(out.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")) as Record<string, unknown>;
}

const WIDE = `| ${"some words | ".repeat(9)}\n|${"---|".repeat(9)}\n| ${"a_long_name_that_does_not_break | ".repeat(9)}\n\n` +
  `<svg viewBox="0 0 900 90" aria-label="a"><rect width="900" height="90"/></svg>\n\n` +
  `<p align="center"><img src="a.png" alt="b" width="1200" height="600"></p>\n\n\`${"a".repeat(200)}\`\n\n${"b".repeat(200)}\n`;

test("a host's rules win, a reset does not, and base.css alone keeps the page whole", { timeout: 60_000 }, async () => {
  const [base = "", theme = ""] = await Promise.all(["base.css", "theme.css"].map((name) => readFile(new URL(name, styles), "utf8")));
  const h2 = 'return [css("h2", "margin-top"), css("h2", "color"), css("h2", "font-size")];';
  const whole = `const boxes = [...document.querySelectorAll("[data-scroll]")];
    return [document.documentElement.scrollWidth <= innerWidth, boxes.map((box) => box.scrollWidth > box.clientWidth),
      document.querySelector("img").getBoundingClientRect().width <= innerWidth];`;
  const found = await measure({
    plain: { css: base + theme, source: "a\n\n## b", measure: h2 },
    reset: { css: `${base}${theme} * { margin: 0; padding: 0; box-sizing: border-box; }`, source: "a\n\n## b", measure: h2 },
    byClass: { css: `.doc h2 { margin: 5px; color: rgb(1, 2, 3); } ${base}${theme}`, source: "a\n\n## b", measure: h2 },
    byElement: { css: `${base}${theme} h2 { margin: 5px; color: rgb(1, 2, 3); }`, source: "a\n\n## b", measure: h2 },
    parts: {
      css: `${base}${theme} .doc td { padding: 1px } .doc > *:first-child { margin-top: 7px } .doc li { margin: 3px } .doc a:focus { outline: none }`,
      source: "# a\n\n- b\n- c\n\n|a|\n|-|\n|b|",
      measure: 'return [css("td", "padding-top"), css("h1", "margin-top"), css("li + li", "margin-top")];',
    },
    themed: { css: base + theme, source: WIDE, measure: whole },
    baseOnly: { css: base, source: WIDE, measure: whole },
  });
  const [margin, , size] = found["plain"] as readonly string[];
  assert.deepEqual([margin, size], ["35.904px", "21.12px"]);
  assert.deepEqual(found["reset"], found["plain"]);
  assert.deepEqual(found["byClass"], ["5px", "rgb(1, 2, 3)", size]);
  assert.deepEqual(found["byElement"], ["5px", "rgb(1, 2, 3)", size]);
  assert.deepEqual(found["parts"], ["1px", "7px", "3px"]);
  assert.deepEqual(found["themed"], [true, [true, true], true]);
  assert.deepEqual(found["baseOnly"], [true, [true, true], true]);
});

test("wide displays scroll inside the column and leave room for MathML", async () => {
  const base = await readFile(new URL("base.css", styles), "utf8");
  const katex = await readFile(new URL(import.meta.resolve("katex/dist/katex.min.css")), "utf8");
  const found = await measure({
    math: {
      css: base + katex.replace(/@font-face\{[^}]+\}/g, ""),
      source: `$$${"a+".repeat(90)}b$$`,
      measure: `const box = document.querySelector("[data-scroll]");
        box.scrollLeft = 50;
        return [document.documentElement.scrollWidth <= innerWidth, box.scrollLeft, box.tabIndex,
          box.querySelector("annotation").textContent.length, box.querySelector(".katex-html").ariaHidden];`,
    },
  });
  assert.deepEqual(found["math"], [true, 50, 0, 181, "true"]);
});
