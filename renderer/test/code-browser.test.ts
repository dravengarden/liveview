import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { render } from "../src/entry.ts";
import { clientScript } from "../tools/client.ts";

test("copy with and without Clipboard access, scrolling and cleanup in Chromium", async () => {
  const chromium = process.env["CHROMIUM"];
  assert.ok(chromium);
  const folder = await mkdtemp(join(tmpdir(), "listing-"));
  try {
    const page = join(folder, "listing.html");
    const body = "\n\t<>&  \n\n" + "line".repeat(500) + "\n";
    const { html } = await render("```\n" + body + "\n```", { lang: "en" });
    const css = await readFile(new URL("../src/styles/base.css", import.meta.url), "utf8");
    await writeFile(page, `<!doctype html><style>${css}.doc{width:300px}</style>
      <main class="doc">${html}</main><output></output>
      <script type="module">
        ${await clientScript()}
        const root = document.querySelector("main");
        const initial = root.innerHTML;
        const button = root.querySelector("button");
        const pre = root.querySelector("pre");
        const results = [pre.scrollWidth > pre.clientWidth, root.scrollWidth === 300];
        const stop = enhance(root);
        let denied = false;
        Object.defineProperty(navigator, "clipboard", {value: {writeText: async value => {
          if (denied) throw Error("denied");
          results.push(value === ${JSON.stringify(body)});
        }}});
        document.execCommand = name => {
          results.push(name === "copy" && document.activeElement.value === ${JSON.stringify(body)});
          return true;
        };
        for (denied of [false, true]) {
          button.focus();
          button.click();
          await new Promise(resolve => setTimeout(resolve, 0));
          results.push(button.textContent === "Copied" && document.activeElement === button);
        }
        stop();
        results.push(root.innerHTML === initial && !document.querySelector("textarea"));
        document.querySelector("output").textContent = results.join(",");
      </script>`);
    const { stdout } = await promisify(execFile)(chromium, [
      "--headless", "--no-sandbox", "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(page).href,
    ]);
    assert.equal(/<output>([^<]*)/.exec(stdout)?.[1], Array(7).fill(true).join(","));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("short listings keep their targets and let the host control all gutters", async () => {
  const chromium = process.env["CHROMIUM"];
  assert.ok(chromium);
  const folder = await mkdtemp(join(tmpdir(), "numbers-"));
  try {
    const page = join(folder, "listing.html");
    const examples = [
      [2, ""], [4, ""], [5, ""], [2, "{1}"], [1, "line-numbers"], [2, 'title="line-numbers"'], [2, "{9}"],
    ] as const;
    const source = examples.map(([count, meta]) =>
      "```console " + meta + "\n" + "echo test\n".repeat(count) + "```").join("\n\n");
    const { html } = await render(source, { lang: "en" });
    const css = await readFile(new URL("../src/styles/theme.css", import.meta.url), "utf8");
    await writeFile(page, `<!doctype html><style>${css}.doc{width:350px}</style>
      <main class="doc">${html}</main><output></output>
      <script>
        const listings = [...document.querySelectorAll("figure")];
        const numbers = () => listings.map(fig => getComputedStyle(fig.querySelector("[data-target]"), "::before").display !== "none");
        const results = [numbers()];
        for (const fig of listings) {
          const button = fig.querySelector("button");
          const selection = getSelection();
          selection.selectAllChildren(fig.querySelector("code"));
          if (selection.toString() !== fig.querySelector("code").textContent) throw Error("number in selection");
          selection.removeAllRanges();
          button.hidden = false;
          const center = el => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
          const header = fig.querySelector("figcaption");
          results.push(Math.abs(center(header) - center(button)) < 1 &&
            Math.abs(center(header) - center(header.firstElementChild)) < 1 &&
            getComputedStyle(header).marginTop === "0px");
        }
        results.push(listings.map(fig => [...fig.querySelectorAll("[data-target]")].map(el => el.dataset.target)));
        const override = document.head.appendChild(document.createElement("style"));
        for (const display of ["inline-block", "none"]) {
          override.textContent = ".doc [data-code] [data-target]::before { display: " + display + "; }";
          results.push(numbers());
        }
        document.querySelector("output").textContent = JSON.stringify(results);
      </script>`);
    const { stdout } = await promisify(execFile)(chromium, [
      "--headless", "--no-sandbox", "--dump-dom", pathToFileURL(page).href,
    ]);
    assert.deepEqual(JSON.parse(/<output>([^<]+)<\/output>/.exec(stdout)?.[1] ?? "null"), [
      [false, false, true, true, true, false, false],
      ...examples.map(() => true),
      examples.map(([count]) => Array.from({ length: count }, (_, i) => `line:${i + 1}`)),
      examples.map(() => true), examples.map(() => false),
    ]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
