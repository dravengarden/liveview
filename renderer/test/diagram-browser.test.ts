import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { diagram } from "../src/components/diagram/diagram.ts";
import { toHtml } from "../src/core/html.ts";
import { EXAMPLES } from "./diagram-examples.ts";

test("the viewer enhances only its version, takes labels from the figure and stops while open", { timeout: 60_000 }, async () => {
  const chromium = process.env["CHROMIUM"];
  assert.ok(chromium);
  const dir = new URL("../src/components/diagram/", import.meta.url);
  const folder = await mkdtemp(join(tmpdir(), "diagram-"));
  try {
    const input = { props: { source: EXAMPLES.chinese }, lang: "zh" };
    const { data } = await diagram.prepare(input);
    const figure = diagram.view({ ...input, root: {}, labels: diagram.labels.zh, data, slot: () => assert.fail() });
    const html = toHtml({ children: [figure] });
    const { stdout: script } = await promisify(execFile)(process.execPath, [
      "build", fileURLToPath(new URL("viewer.ts", dir)), "--minify", "--format=esm",
    ]);
    assert.ok(script.length < 6000, "viewer must stay independent of the publishing engine");
    const css = await Promise.all(["base.css", "theme.css"].map((file) => readFile(new URL(file, dir), "utf8")));
    const page = join(folder, "viewer.html");
    await writeFile(page, `<!doctype html><style>${css.join("\n")}figure{margin:7px}</style>
      ${html}<output></output>
      <script type="module">
        import { enhanceDiagram } from "data:text/javascript;base64,${Buffer.from(script).toString("base64")}";
        const figure = document.querySelector("figure");
        const initial = figure.outerHTML;
        const results = [getComputedStyle(figure).marginLeft];
        figure.dataset.component = "diagram@2";
        enhanceDiagram(figure);
        results.push(figure.querySelectorAll("button").length);
        figure.dataset.component = "diagram@1";
        const stop = enhanceDiagram(figure);
        enhanceDiagram(figure);
        results.push(figure.querySelectorAll("button").length);
        const open = figure.querySelector("button");
        results.push(open.title);
        open.click();
        const dialog = figure.querySelector("dialog");
        results.push(dialog.open);
        dialog.querySelector('[title="旋转"]').click();
        results.push(dialog.querySelector("svg").style.transform.includes("rotate"));
        stop();
        results.push(figure.outerHTML === initial);
        document.querySelector("output").textContent = results.join(",");
      </script>`);
    const { stdout } = await promisify(execFile)(chromium, [
      "--headless", "--no-sandbox", "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(page).href,
    ]);
    assert.equal(/<output>([^<]*)/.exec(stdout)?.[1], "7px,0,1,打开图表,true,true,true");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
