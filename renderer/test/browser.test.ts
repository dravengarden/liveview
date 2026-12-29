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
import { clientScript } from "../tools/client.ts";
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
  readonly live?: boolean;
  readonly source: string;
  /** Runs in the page, 390 pixels wide. It returns what the test compares. */
  readonly measure: string;
}

/** Shows each case in a frame as wide as a phone. */
async function measure(cases: Readonly<Record<string, Case>>): Promise<Readonly<Record<string, unknown>>> {
  assert.ok(chromium, "run this through `nix develop`, which sets CHROMIUM");
  const frames = await Promise.all(Object.entries(cases).map(async ([name, { css, source, measure, live }]) => {
    const { html } = await render(source, { lang: "en", ...(live && { files: { "leaf.png": "sample" } }) });
    const start = live ? `type="module">${await clientScript(html)} enhance(document.querySelector(".doc"));` : ">";
    const page = `<!doctype html><style>body{margin:0}${css}</style><main class="doc">${html}</main>` +
      `<script ${start}const css = (s, p) => getComputedStyle(document.querySelector(s)).getPropertyValue(p);` +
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

test("public styling hooks and opt-in variants survive publication and enhancement", { timeout: 60_000 }, async () => {
  const read = (name: string) => readFile(new URL(name, styles), "utf8");
  const fixture = await read("../../fixtures/components.en.md");
  const source = fixture.replace("Multiply the rate by three.", "~~~js\nconst n = 3\n~~~") + `
## A sample

:::callout {kind=prereq}
Prepare.
:::

:::callout {kind=warning}
Careful.
:::

:::callout {kind=note}
Remember.
:::

:::figure
![Leaf](leaf.png)

A caption.
:::

:::listing Count
~~~js {1}
const count = 4
~~~
:::at 1
Start here.
:::

~~~mermaid
flowchart LR
 A --> B
~~~

~~~js
const leaf = 'green'
~~~

| Left | Right |
| :--- | ---: |
| a | b |

$$x$$
`;
  const sheets = ["base", "theme", "../parts/theme", "../components/tabs/base", "../components/tabs/theme",
    "../components/callout/theme", "../components/figure/base", "../components/diagram/base", "variants"];
  const css = (await Promise.all(sheets.map(name => read(name + ".css")))).join("\n");
  const example = await read("../../fixtures/field-notes.css");
  assert.ok((await read("../../README.md")).includes(example));
  assert.ok(example.trim().split("\n").length <= 80);
  const found = await measure({
    independent: { css: example, source, measure: 'return [css("h2", "border-top-style"), document.documentElement.scrollWidth <= innerWidth];' },
    variants: {
      source, live: true, css: css + ".doc{width:240px;margin:auto;--doc-outset:40px;--doc-font-label:monospace}",
      measure: `
        const one = s => document.querySelector(s);
        const root = one(".doc");
        const values = a => [...new Set([...root.querySelectorAll("["+a+"]")].map(n => n.getAttribute(a)))].sort();
        const before = (s,p) => getComputedStyle(one(s),"::before")[p];
        const line = "[data-code] [data-target]";
        const code = ".doc > [data-code]";
        const button = '[role=tab][aria-selected=true]';
        const defaults = [before(line,"display"),css(button,"border-radius"),before("h2","content")];
        Object.assign(root.dataset,{docCards:"prereq",docCode:"dark",docHeader:"marked",docLines:"on",
          docWide:"code table diagram figure",docHeadings:"numbered",docTabs:"pills",docJoin:""});
        const palette = () => [css(code,"background-color"),css(code+" [data-token=keyword]","color")];
        const dark = palette();
        document.documentElement.dataset.colorScheme = "dark";
        const fixed = palette();
        root.dataset.docCode = "light";
        const shown = before(line,"display");
        root.dataset.docLines = "off";
        return {
          kinds:values("data-kind"), slots:values("data-slot"), components:values("data-component"), tones:values("data-tone"),
          missing:["p[data-header]","svg[data-icon]","details[data-disclosure]","[data-steps] li[data-step]",
            "button[data-copy-code][data-chrome]","span[data-marked]","[data-panel][data-inactive]",
            "[data-controls]","[data-results]","[data-scroll] table td[data-align]"].filter(s=>!one(s)),
          defaults, dark, fixed, light:palette(), lines:[shown,before(line,"display")],
          card:css("[data-tone=prereq]","background-color"), bare:css("[data-tone=key]","background-color"),
          widths:["[data-tabs]","[data-table]","[data-code]","[data-figure]",'[data-component="diagram@1"]']
            .map(s=>one(".doc > "+s).offsetWidth),
          numbered:before("h2","content").includes("counter(doc-section)"),
          marks:before(code+" figcaption","backgroundColor"), font:css("[data-header]","font-family"),
          pill:parseFloat(css(button,"border-radius"))>44,
          joint:one("[role=tablist]").getBoundingClientRect().bottom-one("[role=tabpanel] [data-code]").getBoundingClientRect().top
        };`,
    },
  });
  assert.deepEqual(found["independent"], ["solid", true]);
  const dark = ["rgb(26, 29, 38)", "rgb(217, 169, 252)"];
  assert.deepEqual(found["variants"], {
    kinds: ["code", "component", "image", "math", "prose", "table"],
    slots: ["body", "caption", "items", "tail"],
    components: ["chart@1", "diagram@1", "explore@1", "figure@1", "listing@1", "results@1", "tabs@1", "walkthrough@1"],
    tones: ["key", "note", "prereq", "warning"], missing: [],
    defaults: ["none", "0px", "none"], dark, fixed: dark, light: ["rgb(255, 253, 249)", "rgb(128, 52, 138)"],
    lines: ["inline-block", "none"], card: "rgb(26, 29, 38)", bare: "rgba(0, 0, 0, 0)",
    widths: [320, 320, 320, 320, 320], numbered: true, marks: "rgb(250, 106, 87)", font: "monospace", pill: true, joint: 0,
  });
});
