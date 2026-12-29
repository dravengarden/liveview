// bun tools/diagram-coverage.ts corpus.json (an array of { code }) or --library <directory>
// Both modes exercise the public page path. Report counts only, never document content.
import { glob, lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { type Element, renderTree, toHtml } from "../src/entry.ts";

const [, , mode, directory] = process.argv;

async function* sources() {
  if (mode === "--library" && directory) {
    const paths: string[] = [];
    for await (const path of glob("**/*.md", { cwd: directory })) paths.push(path);
    paths.sort();
    for (const path of paths) {
      if (!(await lstat(join(directory, path))).isFile()) continue;
      yield { source: await readFile(join(directory, path), "utf8"), lang: /(^|\/)zh\//.test(path) ? "zh" : "en" };
    }
    return;
  }
  if (!mode) throw new Error("Expected corpus.json or --library <directory>");
  const corpus: unknown = JSON.parse(await readFile(mode, "utf8"));
  if (!Array.isArray(corpus) || !corpus.length) throw new Error("Expected a nonempty array");
  for (const item of corpus) {
    if (!item || typeof item !== "object" || typeof item.code !== "string") throw new Error("Expected code");
    yield { source: "```mermaid\n" + item.code + "\n```", lang: "en" };
  }
}

const sizes: number[] = [];
const times: number[] = [];
const counts = new Map<string, number>();
const distinct = new Set<string>();
let pages = 0;
let illustrated = 0;
let variants = 0;
let failures = 0;
let information = 0;

function figures(node: Element, found: Map<string, Element>): void {
  if (node.properties["data-component"] === "diagram@1") {
    found.set(String(node.properties["data-block"]), node);
    return;
  }
  for (const child of node.children) if (child.type === "element") figures(child, found);
}

async function check(source: string, lang: string): Promise<void> {
  const start = performance.now();
  const page = await renderTree(source, { lang });
  times.push(performance.now() - start);
  const blocks = page.blocks.blocks.filter(block => block.kind === "component");
  if (!blocks.length) {
    if (mode !== "--library") throw new Error("Missing component");
    return;
  }
  illustrated++;
  const rendered = new Map<string, Element>();
  for (const node of page.tree.children) if (node.type === "element") figures(node, rendered);

  for (const block of blocks) {
    const figure = rendered.get(block.id);
    const data = page.components?.[block.id]?.data;
    if (!figure || !data || typeof data !== "object" || !("diagram" in data)
      || typeof data["diagram"] !== "string" || typeof data["source"] !== "string") throw new Error("Drawing");
    const last = block.line + data["source"].split("\n").length;
    information += page.problems.filter(p => p.level === "information" && p.line > block.line && p.line <= last).length;
    const html = toHtml({ children: [figure] });
    const drawings = html.match(/<svg\b[\s\S]*?<\/svg>/g) ?? [];
    if (drawings.length !== (data["narrow"] ? 2 : 1)) throw new Error("Widths");
    if (data["text"] !== block.text) throw new Error("Text");
    for (const drawing of drawings) {
      if (/<(script|foreignObject|image|a|style|iframe)[\s>]|\son\w+="|(?:href|src)="|url\(|@import|\sid="/i.test(drawing)) {
        throw new Error("Active or external content");
      }
      const targets = new Set(Array.from(drawing.matchAll(/ data-target="([^"]+)"/g), ([, key]) => key));
      for (const { key } of block.targets) {
        if (!targets.has(key.replaceAll("&", "&amp;").replaceAll(">", "&gt;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"))) {
          throw new Error("Target");
        }
      }
    }
    distinct.add(data["source"]);
    counts.set(data["diagram"], (counts.get(data["diagram"]) ?? 0) + 1);
    variants += drawings.length;
    sizes.push(Buffer.byteLength(html));
  }
}

for await (const { source, lang } of sources()) {
  pages++;
  try {
    await check(source, lang);
  } catch {
    failures++;
    console.error("Failed page", pages);
  }
}
const sum = times.reduce((total, value) => total + value, 0);
const percentile = (values: number[], p: number): number =>
  values.sort((a, b) => a - b)[Math.floor(values.length * p)] ?? 0;
console.log({
  pages, illustrated, diagrams: sizes.length, distinct: distinct.size, kinds: Object.fromEntries(counts), failures, information,
  variants, shared: sizes.length * 2 - variants, medianBytes: percentile(sizes, 0.5),
  totalMs: sum, meanPageMs: sum / times.length, medianPageMs: percentile(times, 0.5), p99PageMs: percentile(times, 0.99),
});
if (failures || !sizes.length) process.exitCode = 1;
