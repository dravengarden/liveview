import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { render } from "../src/entry.ts";
import { clientScript } from "../tools/client.ts";

const code = "~~~js\nlet n = 1\nn++\n~~~";
const graph = "~~~mermaid\nflowchart LR\n  A[Seed] --> B[Leaf]\n~~~";
const walk = (source: string, a: string, b: string) =>
  [":::walkthrough Growth", source, ":::step Start {on=" + a + "}", "Before.", ":::step End {on=" + b + "}", "After.", ":::"].join("\n");

test("steps use a real list and speak each number before its text", async () => {
  const page = await render(":::steps\n:::step Start\nBefore.\n:::step End\nAfter.\n:::", { lang: "zh" });
  assert.deepEqual(page.problems, []);
  assert.match(page.html, /<ol data-slot="items"><li /);
  assert.deepEqual(page.blocks.blocks.map(b => b.spoken ?? b.text), ["", "第 1 步。Start", "Before.", "第 2 步。End", "After."]);
  assert.doesNotMatch(page.html, /<button|data-component/);
});

test("check all missing parts on the step lines and reject extra content", async () => {
  for (const [source, kind] of [[walk(code, "3", "2-1"), "unknown-line"], [walk(graph, "C", "D"), "unknown-node"]] as const) {
    const page = await render(source, { lang: "en" });
    assert.deepEqual(page.problems.map(p => [p.code, p.line]), [[kind, 6], [kind, 8]]);
  }
  const extra = await render(walk(code + "\n\nExtra", "1", "2"), { lang: "en" });
  assert.equal(extra.problems[0]?.code, "wrong-content");
});

test("code walkthroughs use the page event, range lookup and fully removable controls", async () => {
  const { html, problems } = await render(walk(code, "1-2", "2"), { lang: "en" });
  assert.deepEqual(problems, []);
  const script = await clientScript(html);
  const bundle = Buffer.from(script.split("base64,")[1]!.split('"')[0]!, "base64").toString();
  assert.doesNotMatch(bundle, /dg-open|tablist|mermaid|shiki/i);
  const chromium = process.env["CHROMIUM"];
  assert.ok(chromium);
  const dir = await mkdtemp(join(tmpdir(), "guide-"));
  try {
    const page = join(dir, "index.html");
    const path = fileURLToPath(new URL("../src/contract/entry.ts", import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, ["build", path, "--minify"]);
    await writeFile(page, `<!doctype html><main>${html}</main><output></output><script type="module">
      import { announce } from "data:text/javascript;base64,${Buffer.from(stdout).toString("base64")}";
      ${script}
      const root = document.querySelector("main"), before = root.innerHTML;
      const stop = enhance(root), buttons = root.querySelectorAll("li button");
      let calls = 0;
      root.addEventListener("place", () => calls++);
      buttons[0].click();
      const checks = [calls === 1, root.querySelectorAll("[data-on]").length === 2];
      checks.push(buttons[0].textContent === "1", buttons[1].textContent === "2", buttons[0].getAttribute("aria-pressed") === "true");
      announce(root,{ block: root.querySelector("li:last-child p[data-block]").dataset.block, target:"block" });
      checks.push(buttons[1].getAttribute("aria-pressed") === "true", root.querySelector("[data-on]").dataset.target === "line:2");
      announce(root,null);
      checks.push(!root.querySelector("[data-on]"));
      stop();
      checks.push(root.innerHTML === before);
      document.querySelector("output").textContent = checks.map(Number).join("");
    </script>`);
    const output = await promisify(execFile)(chromium, [
      "--headless", "--no-sandbox", "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(page).href,
    ]);
    assert.equal(/<output>([^<]*)/.exec(output.stdout)?.[1], "111111111");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
