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

test("places follow the visible DOM and exact component versions clean up", async () => {
  const chromium = process.env["CHROMIUM"];
  assert.ok(chromium);
  const dir = await mkdtemp(join(tmpdir(), "places-"));
  try {
    const page = join(dir, "index.html");
    const path = fileURLToPath(new URL("../src/contract/entry.ts", import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, ["build", path, "--minify"]);
    const rows = ["AB", "12", "34"].map(pair =>
      "<tr>" + [...pair].map(value => "<td>" + value + "</td>").join("") + "</tr>");
    const sources = [
      "<table>" + rows.join("") + "</table>",
      "|A|B|\n|-|-|\n|1|2|\n|3|4|",
      "<table><thead>" + rows.slice(0, 2).join("") + "</thead><tbody>" + rows[2] + "</tbody></table>",
    ];
    const tables = await Promise.all(sources.map(source => render(source, { lang: "en" })));
    const records = tables.map(page => page.blocks.blocks[0]!);
    assert.deepEqual(records.map(record => record.headerRows), [0, 1, 2]);
    assert.equal(new Set(records.map(record => record.id)).size, 1);
    assert.equal(new Set(records.map(record => record.hash)).size, 1);
    const { html } = await render("```\na\nb\nc\n```\n\n|A|B|\n|-|-|\n|1|2|", { lang: "en" });
    await writeFile(page, `<!doctype html><main>
      <details><summary>Open</summary><section data-component="list@1" data-block="one">
        <span hidden data-target="k">Hidden</span><b data-target="k">Visible</b>
        <i data-target="k">Again</i>
        <div data-block="two" data-component="list@2"><span data-target="k">Nested</span></div>
      </section></details>${html}</main>${tables.map(t => "<article>" + t.html + "</article>").join("")}<output></output>
      <script type="module">
        import { locate, announce } from "data:text/javascript;base64,${Buffer.from(stdout).toString("base64")}";
        ${await clientScript()}
        const root = document.querySelector("main");
        const initial = root.innerHTML;
        const events = [];
        const stop = enhance(root, {"list@1": node => {
          node.classList.add("live");
          const receive = e => events.push(e.detail?.target ?? "end");
          root.addEventListener("place", receive);
          return () => { node.removeAttribute("class"); root.removeEventListener("place", receive); };
        }});
        const get = (id, target) => locate(root, id, target).map(n => n.textContent).join("");
        const results = [root.querySelectorAll(".live").length === 1, get("one", "k") === ""];
        announce(root, {block:"one", target:"k"});
        results.push(get("one","k") === "VisibleAgain", get("missing","k") === "");
        root.querySelector("b").hidden = true;
        results.push(get("one","k") === "Again");
        root.setAttribute("data-changed", "");
        results.push(locate(root, "one", "k")[0] === root.querySelector("section"));
        root.removeAttribute("data-changed");
        const code = root.querySelector("pre").dataset.block;
        const table = root.querySelector("[data-table]").dataset.block;
        results.push(get(code,"line:1-2") === "ab", get(code,"line:2-4") === "",
          get(table,"row:1") === "12", get(table,"col:2") === "B2", get(table,"cell:1,2") === "2");
        const records = ${JSON.stringify(records)};
        document.querySelectorAll("article").forEach((article, i) => {
          const first = ["AB", "12", "34"][i];
          for (const key of [records[i], records[i].id]) {
            const text = target => locate(article, key, target).map(n => n.textContent).join("");
            results.push(text("row:1") === first, text("cell:1,2") === first[1],
              text("row:" + (4 - i)) === "", text("col:2") === "B24");
          }
        });
        announce(root, null);
        // The record also works when a host puts every row in a single body.
        const flat = root.nextElementSibling;
        results.push(locate(flat, records[2], "row:1")[0]?.textContent === "34");
        stop(); stop();
        announce(root, null);
        root.querySelector("details").open = false;
        root.querySelector("b").hidden = false;
        results.push(events.join() === "k,end", root.innerHTML === initial);
        document.querySelector("output").textContent = results.map(Number).join("");
      </script>`);
    const output = await promisify(execFile)(chromium, [
      "--headless", "--no-sandbox", "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(page).href,
    ]);
    assert.equal(/<output>([^<]*)/.exec(output.stdout)?.[1], "1".repeat(38));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
