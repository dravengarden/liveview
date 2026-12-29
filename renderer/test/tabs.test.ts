import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { render } from "../src/entry.ts";
import { clientScript } from "../tools/client.ts";

const nested = [
  ":::tabs", ":::tab First", "A", ":::tab Second", ":::fold Details",
  ":::tabs", ":::tab Red", "B", ":::tab Blue", "## Target", "C", ":::", ":::", ":::",
].join("\n");

test("tab counts, titles, misplaced text and empty panels are checked", async () => {
  const source = ":::tabs\nBad\n:::tab\n:::tab B\nText\n:::";
  const page = await render(source, { lang: "en" });
  assert.deepEqual(page.problems.map(p => p.code), ["wrong-content", "missing-prop", "empty"]);
  for (const count of [1, 2, 5, 6]) {
    const result = await render(":::tabs\n" + ":::tab Name\nBody\n".repeat(count) + ":::", { lang: "zh" });
    assert.deepEqual(result.problems.map(p => p.code), count === 1 ? ["too-few"] : count === 6 ? ["too-many"] : []);
  }
});

test("static panels, roving focus, nested section destinations and cleanup in Chromium", async () => {
  const chromium = process.env["CHROMIUM"];
  assert.ok(chromium);
  const dir = await mkdtemp(join(tmpdir(), "panels-"));
  try {
    const page = join(dir, "index.html");
    const path = fileURLToPath(new URL("../src/contract/entry.ts", import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, ["build", path, "--minify"]);
    const { html, problems } = await render(nested, { lang: "en" });
    assert.deepEqual(problems, []);
    const sheets = await Promise.all(["components/tabs/base.css", "parts/theme.css", "components/tabs/theme.css"]
      .map(name => readFile(new URL("../src/" + name, import.meta.url), "utf8")));
    await writeFile(page, `<!doctype html><style>${sheets.join("\n")}</style><main class="doc">${html}</main><output></output>
      <script type="module">
        import { locate, announce } from "data:text/javascript;base64,${Buffer.from(stdout).toString("base64")}";
        ${await clientScript()}
        const root = document.querySelector("main");
        const initial = root.innerHTML;
        const panels = [...root.querySelectorAll("[data-panel]")];
        const checks = [panels[0].offsetWidth > 0 && panels[1].offsetWidth > 0];
        const stop = enhance(root);
        const [a,b,c,d] = root.querySelectorAll("[role=tab]");
        const selected = t => t.tabIndex === 0 && t.getAttribute("aria-selected") === "true" &&
          document.getElementById(t.getAttribute("aria-controls")).getAttribute("aria-labelledby") === t.id;
        checks.push(selected(a), b.tabIndex === -1, panels[1].offsetWidth === 0, panels[0].firstChild.offsetWidth === 0);
        const key = (tab, key) => tab.dispatchEvent(new KeyboardEvent("keydown", {key}));
        key(a,"ArrowLeft"); checks.push(selected(b), document.activeElement === b);
        key(b,"ArrowRight"); checks.push(selected(a));
        key(a,"End"); checks.push(selected(b));
        key(b,"Home"); checks.push(selected(a));
        const block = root.querySelector("h2").dataset.block;
        checks.push(locate(root,block,"block").length === 0);
        announce(root, {block, target:"block"});
        checks.push(selected(b), selected(d), document.activeElement === a,
          locate(root,block,"block").length === 1, root.querySelector("details").open);
        announce(root,null);
        a.click(); checks.push(selected(a));
        stop(); stop();
        root.querySelector("details").open = false;
        announce(root, {block:panels[1].dataset.block,target:"block"});
        checks.push(root.innerHTML === initial);
        document.querySelector("output").textContent = checks.map(Number).join("");
      </script>`);
    const output = await promisify(execFile)(chromium, [
      "--headless", "--no-sandbox", "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(page).href,
    ]);
    assert.equal(/<output>([^<]*)/.exec(output.stdout)?.[1], "1".repeat(18));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a page loads only its registrations and leaves data parsing asleep", async () => {
  const script = `
    import { render } from "./src/entry.ts";
    for (const source of ["Text", ":::fold More\\nBody\\n:::", ":::tabs\\n:::tab A\\nOne\\n:::tab B\\nTwo\\n:::"]) {
      await render(source, { lang: "en" });
      const names = Object.keys(require.cache).filter(p => p.endsWith(".catalog.ts") || p.includes("/node_modules/yaml/"));
      console.log(names.map(p => p.split("/").pop()).sort().join(",") || "none");
    }
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ["-e", script], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
  });
  assert.equal(stdout.trim(), "none\nfold.catalog.ts\nfold.catalog.ts,tab.catalog.ts,tabs.catalog.ts");
});
