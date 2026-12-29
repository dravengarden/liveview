// Production reader, actual renderer assets and a fresh disk-backed replica.
// Chromium exposes Long Tasks. The rest of the library gate runs in WebKit.
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CONTRACT } from "../../renderer/src/contract/blocks.domain.ts";
import { render } from "../../renderer/src/entry.ts";
import { startLibraryServer } from "./server.ts";
import { chapterName, digest, slugOf } from "./library.ts";

const { chromium } = await import(join(process.env.PLAYWRIGHT_CORE!, "index.mjs"));
const at = process.argv.indexOf("--dist");
const dist = at < 0 ? "web/dist" : process.argv[at + 1]!;
const store = join(tmpdir(), `reader-assets-${process.pid}.json`);
const built = Bun.spawnSync(["bun", "web/worker/assets.mjs", store]);
if (!built.success) throw new Error(built.stderr.toString());
const assets: Record<string, string> = await Bun.file(store).json();
await Bun.file(store).delete();
const blob = (body: string) => ({
  hash: digest(body), body,
});
const files = Object.entries(assets).filter(([name]) => name !== "interactive.js").map(([name, data]) => ({ ...blob(data), name }));
const chapter = (n: number) => `${slugOf(1)}/${chapterName(n)}`;
const versions: { hash: string; body: string; path: string; dependencies: string[] }[] = [];
// At least as much HTML as the largest published chapter, with math, text
// and nested inline markup. The ordinary chapter has just prose.
for (const [n, expression] of [[1, ""], [3, " $\\sum_{k=1}^{n} (x_k - \\bar{x})^2 / n$"]] as const) {
  const source = Array.from({ length: expression ? 155 : 50 }, (_, i) =>
    `The **${i + 1}** measurements follow the same trend.${expression}`).join("\n\n");
  const { html } = await render(`# Reading ${n}\n\n${source}`, { lang: "en" });
  if (expression && html.length < 475_119) throw new Error(`Stress page too small: ${html.length}`);
  const resources = files.filter((f) => expression || f.name !== "math.css");
  const page = blob(JSON.stringify({
    v: 2, contract: CONTRACT, html, title: "Reading", outline: [], blocksHash: "unused",
    resources: resources.map(({ name, hash }) => ({ name, hash })),
  }));
  const path = `${slugOf(1)}/text/en/${chapterName(n)}#document`;
  versions.push({ ...page, path, dependencies: resources.map((r) => r.hash) });
  console.log(`Reader fixture: ${html.length} bytes HTML`);
}
const server = startLibraryServer(dist, 0, 1);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, headless: true });
try {
  server.held = true;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  await page.goto(server.origin + "/gate/seed");
  await page.waitForFunction(() => document.title !== "seeding", null, { timeout: 120_000 });
  if (await page.title() !== "seeded") throw new Error(await page.title());
  type Seed = { files: typeof files; versions: typeof versions };
  await page.evaluate(async ({ files, versions }: Seed) => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open("liveview-replica");
      open.onsuccess = () => resolve(open.result);
    });
    const tx = db.transaction(["blobs", "paths"], "readwrite");
    for (const file of [...files, ...versions]) {
      const data = new TextEncoder().encode(file.body).buffer;
      const hash = file.hash;
      const version = "path" in file
        ? { path: file.path, kind: "document", dependencies: file.dependencies }
        : { path: "@document/" + hash, kind: "dependency" };
      const url = "/api/blob/" + hash + (version.kind === "document" ? "?body=2" : "");
      tx.objectStore("paths").put({ ...version, bytes: data.byteLength, url, hash });
      tx.objectStore("blobs").put({ hash, kind: version.kind, bytes: data.byteLength, pinned: 0, present: 1, mtime: 1, data });
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, { files, versions });
  await page.goto(server.origin);
  await page.waitForTimeout(2000);
  await page.context().setOffline(true);
  const results = await page.evaluate(async (paths: string[]) => {
    const tasks: PerformanceEntry[] = [];
    const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries()));
    observer.observe({ type: "longtask" });
    const shifts: PerformanceEntry[] = [];
    const layout = new PerformanceObserver((list) => shifts.push(...list.getEntries()));
    layout.observe({ type: "layout-shift" });
    const samples = [];
    for (const index of [0, 1, 2, 1, 2, 1, 2, 3]) {
      const start = performance.now();
      location.hash = "#" + encodeURIComponent(paths[index]!) + "&lang=en";
      const selector = index % 2 ? ".doc" : ".markdown-body";
      const heading = index % 2 ? "Reading " + index : "Place 1." + index;
      while (!document.querySelector(selector + " h1")?.textContent?.includes(heading)) {
        if (performance.now() - start > 3000) throw new Error(`Missing ${heading}`);
        await new Promise((resolve) => setTimeout(resolve, 4));
      }
      // Include layout, not just insertion.
      const article = document.querySelector(selector)!;
      article.getBoundingClientRect();
      const time = performance.now() - start;
      // A chapter change replaces the visible text. Count later shifts of
      // that text, not size estimates for unpainted content below the fold.
      await new Promise((resolve) => setTimeout(resolve, 240));
      if (document.querySelectorAll("[data-chapter-tools]").length !== index % 2 ||
        document.querySelectorAll(".doc, .markdown-body").length !== 1) {
        throw new Error("The previous chapter was left mounted");
      }
      const longest = Math.max(0, ...tasks.filter((task) => task.startTime >= start).map((task) => task.duration));
      const shifted = shifts.some((entry) => entry.startTime >= start &&
        (entry as PerformanceEntry & { sources: { node: Node | null }[] }).sources.some(({ node }) => article.contains(node)));
      samples.push({ index, time, longest, shifted });
    }
    observer.disconnect();
    layout.disconnect();
    return samples;
  }, [0, 1, 2, 3].map(chapter));
  console.log("Reader timings (ms)", JSON.stringify(results));
  if (results.some(({ index, time, longest, shifted }) => index % 2 && (time >= 100 || longest > 50 || shifted))) {
    throw new Error("Stored chapter exceeded the reader budget");
  }
} finally {
  await browser.close();
  server.stop();
}
