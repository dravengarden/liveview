// bun tools/diagram-coverage.ts corpus.json
// Input is an array of { code } records. Report counts only, even on failure.
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { diagram } from "../src/components/diagram/diagram.ts";
import { toHtml } from "../src/core/html.ts";

const file = process.argv[2];
if (!file) throw new Error("Expected corpus.json");
const corpus: unknown = JSON.parse(await readFile(file, "utf8"));
if (!Array.isArray(corpus) || !corpus.length) throw new Error("Expected a nonempty array");

const sizes: number[] = [];
const times: number[] = [];
const counts = new Map<string, number>();
let variants = 0;
let failures = 0;
let drawingMs = 0;
let information = 0;

async function check(item: unknown): Promise<void> {
  if (!item || typeof item !== "object" || !("code" in item) || typeof item.code !== "string") throw new Error("Input");
  const input = { props: { source: item.code }, lang: "en" };
  const start = performance.now();
  const description = await diagram.describe(input);
  if (description.problems.some((problem) => problem.level === "error")) throw new Error("Reading");
  const before = performance.now();
  const { data, problems } = await diagram.prepare(input);
  drawingMs += performance.now() - before;
  if (!data || problems.some((problem) => problem.level === "error")) throw new Error("Drawing");
  information += problems.length;
  const figure = diagram.view({ ...input, data, root: {}, labels: diagram.labels.en, slot: () => { throw new Error("Slot"); } });
  const html = toHtml({ children: [figure] });
  times.push(performance.now() - start);
  const drawings = [data.wide, ...(data.narrow ? [data.narrow] : [])];
  if (data.text !== description.text) throw new Error("Text");
  for (const drawing of drawings) {
    if (/<(script|foreignObject|image|a|style|iframe)[\s>]|\son\w+="|(?:href|src)="|url\(|@import|\sid="/i.test(drawing)) throw new Error("Active or external content");
    const targets = new Set(Array.from(drawing.matchAll(/ data-target="([^"]+)"/g), ([, key]) => key));
    for (const { key } of description.targets) {
      if (!targets.has(key.replaceAll("&", "&amp;").replaceAll(">", "&gt;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"))) throw new Error("Target");
    }
  }
  counts.set(data.diagram, (counts.get(data.diagram) ?? 0) + 1);
  variants += drawings.length;
  sizes.push(Buffer.byteLength(html));
}

for (const [index, item] of corpus.entries()) {
  try {
    await check(item);
  } catch (cause) {
    failures++;
    console.error(index, cause instanceof Error ? cause.message.split("\n")[0]?.slice(0, 32) : "Error");
  }
}
const sum = times.reduce((total, value) => total + value, 0);
const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
console.log({
  diagrams: corpus.length, kinds: Object.fromEntries(counts), failures, information,
  variants, shared: sizes.length * 2 - variants, medianBytes: median(sizes),
  prepareMs: drawingMs, totalMs: sum, meanMs: sum / times.length, medianMs: median(times),
});
if (failures) process.exitCode = 1;
