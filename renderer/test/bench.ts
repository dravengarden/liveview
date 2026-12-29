// The speed of the renderer, on documents made here. `bun run bench` prints the numbers,
// and budget.test.ts holds them to their limits.

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { render } from "../src/entry.ts";

const repeat = (part: string) => (size: number): string => part.repeat(Math.ceil(size / part.length));

const ENGLISH = `## Folding a boat

Take a *square* sheet and fold it "in half", then open it again. The [crease](folds.md) is a guide for every
step that follows, so press it **firmly** with a nail; \`step 2\` needs it.

- Turn the sheet over.
- Fold both corners to the middle.
  - Not past it.

Paper has a grain, and it folds more easily along it than across it. Bend the sheet gently both ways before the
first fold and feel which one gives way sooner. A boat that is folded along the grain keeps its edges straight for
longer, and it stands lower in the water, because its sides lean out less. For a large sheet the difference is
easy to see: across the grain the crease is rough, and small cracks show where the colour comes off.

If the sheet is damp, let it dry under a book. Nothing else in these steps needs time, and a mistake costs no more
than another sheet of paper.

`;
const CHINESE = `## 折一只船

先把纸**对折，**再打开。这条*折痕*是后面每一步的基准，
所以要用指甲压实；“第二步”会用到它，见[折法](folds.md)。

1. 把纸翻过来。
2. 两个角折向中线。

纸有纹理，顺着纹理折比横着折容易。折第一下之前，先把整张纸朝两个方向各弯一弯，感觉哪一边更早让步。顺着纹理折出来的船，
边缘更久不变形，浮在水上也更低，因为两侧向外张得少。纸越大，差别越明显：横着折的折痕是毛糙的，掉色的地方会露出细小的裂纹。

如果纸是潮的，就夹在书里晾干。这些步骤里没有别的地方需要等待；折错了，也不过是再换一张纸。

`;
const MIXED = `| Paper | Weight | Use |
|---|---:|---|
| Kraft | 80 g | boats, *boxes* |
| Washi | 30 g | cranes |

> A note<sup>1</sup> on <kbd>Enter</kbd>.

<details>
<summary>More</summary>

![A boat](boat.png)

</details>

`;

/** Documents like those that people write. */
export const ORDINARY: Readonly<Record<string, (size: number) => string>> = {
  english: repeat(ENGLISH),
  chinese: repeat(CHINESE),
  mixed: repeat(MIXED + ENGLISH + CHINESE),
};

const deeper = (line: (depth: number) => string) => (size: number): string => {
  let text = "";
  for (let depth = 1; text.length < size; depth += 1) text += line(depth);
  return text;
};

/** Documents that made, or could make, the time grow faster than the length. */
export const HOSTILE: Readonly<Record<string, (size: number) => string>> = {
  "many scopes": repeat(":::explore Count\n~~~state\nvalues: { n: '1+1' }\n~~~\n{{n}}\n:::\n"),
  "many listings": repeat(":::listing\n~~~\nX\n~~~\n:::at 1\nNote\n:::\n"),
  "many figures": repeat(":::figure\n![A](a.png)\n\nCaption\n:::\n"),
  "many procedures": repeat(":::steps\n:::step Start\nA\n:::step End\nB\n:::\n"),
  "many tabs": repeat(":::tabs\n:::tab A\nOne\n:::tab B\nTwo\n:::\n"),
  "many folds": repeat(":::fold Extra\nBody\n:::\n"),
  "deep folds": repeat(":::fold Extra\n".repeat(70) + "Body\n" + ":::\n".repeat(70)),
  "unmatched values": repeat("{{"),
  "raw values": repeat("{{n}} "),
  "long code line": (size) => "```json\n" + "(".repeat(size) + "\n```",
  "long code block": (size) => "```json\n" + repeat('  "name": 42,\n')(size) + "```",
  "small code blocks": repeat("```json\n42\n```\n"),
  "one paragraph": repeat("word \"q\" it's\n"),
  "one word": repeat("a"),
  "blank lines": repeat("\n"),
  "equal headings": repeat("# a\n\n"),
  "headings by underline": repeat("a\n---\n"),
  "a heading of many lines": (size) => `${repeat("a *b* c\n")(size)}---\n`,
  "quotes in quotes": repeat("> "),
  "deeper quotes": deeper((depth) => `${">".repeat(depth)}\n`),
  "lists in lists": repeat("+ "),
  "deeper lists": deeper((depth) => `${"  ".repeat(depth)}- a\n`),
  "list items": repeat("- a\n"),
  "stars": repeat("a**b"),
  "open emphasis": repeat("*a **b "),
  "tildes": repeat("~~a "),
  "brackets": repeat("["),
  "open links": repeat("[a]("),
  "open images": repeat("![a]("),
  "lost references": repeat("[a][b] "),
  "definitions": deeper((depth) => `[a${depth}]: b\n`),
  "longer backticks": deeper((depth) => `${"`".repeat(depth)} `),
  "dollars": repeat("$a "),
  "dollar runs": repeat("$"),
  "escaped dollars": repeat("\\$"),
  "unpaired displays": repeat("$$x$ "),
  "open display": (size) => "$$" + repeat("x\n")(size),
  "many displays": repeat("$$a+b$$\n\n" + "plain ".repeat(40) + "\n\n"),
  "bare addresses": repeat("www.a.b c@d.e https://f.g/h "),
  "addresses beside punctuation": repeat("www.example.org，"),
  "open comments": repeat("a <!-- "),
  "comments in a block": repeat("<!--"),
  "open tags": repeat("<a "),
  "open quotes in tags": (size) => `<div>${repeat("<a '")(size)}</div>`,
  "tags that end nothing": repeat("</b>"),
  "open blocks": repeat("<div>\n\na\n\n"),
  "unknown tags": repeat("a <T> "),
  "attributes": (size) => `<b ${deeper((depth) => `a${depth} `)(size)}>x</b>`,
  "open drawings": repeat("<svg>\n\n"),
  "drawings with stray tags": repeat("<svg><g/></svg></b>\n"),
  "a long value in a drawing": (size) => `<svg><rect fill="${repeat("a")(size)}"/></svg>`,
  "spaces in HTML": (size) => `<p>a${repeat(" ")(size)}b</p>`,
  "wide tables": (size) => `${repeat("|a")(size / 2)}|\n${repeat("|-")(size / 2)}|\n`,
  "short rows": (size) => {
    const width = Math.sqrt(size / 2);
    return `${"|a".repeat(width)}|\n${"|-".repeat(width)}|\n${repeat("|\n")(size / 2)}`;
  },
  "open front matter": (size) => `---\n${repeat("a: b\n")(size)}`,
};

/**
 * Work of the same kind as a parser's, so that a slow or busy machine slows both down:
 * it reads characters, makes small objects, and joins strings.
 */
export function reference(text: string): number {
  const counts = new Map<string, number>();
  let written = 0;
  for (let round = 0; round < 40; round += 1) {
    const words: { readonly kind: number; readonly text: string }[] = [];
    let start = 0;
    for (let at = 0; at <= text.length; at += 1) {
      const code = text.charCodeAt(at);
      if (code > 32) continue;
      words.push({ kind: code, text: text.slice(start, at) });
      start = at + 1;
    }
    for (const word of words) counts.set(word.text, (counts.get(word.text) ?? 0) + 1);
    written += words.map((word) => `<${word.kind}>${word.text}`).join("").length;
  }
  return written + counts.size;
}

export const milliseconds = async (work: () => unknown): Promise<number> => {
  const start = performance.now();
  await work();
  return performance.now() - start;
};

export interface Speed {
  /** Milliseconds for 10,000 characters. */
  readonly time: number;
  /** The same, as a multiple of the reference for 10,000 characters. */
  readonly relative: number;
}

/** The best of several rounds, each beside a round of the reference. */
export async function speed(document: string, rounds = 15): Promise<Speed> {
  const text = repeat(ENGLISH)(10_000).slice(0, 10_000);
  let best = Infinity;
  let base = Infinity;
  for (let round = 0; round < rounds; round += 1) {
    best = Math.min(best, await milliseconds(() => render(document, { lang: "en" })));
    base = Math.min(base, await milliseconds(() => reference(text)));
  }
  const time = best / document.length * 10_000;
  return { time, relative: time / base };
}

/**
 * How many times longer a document of four times the length takes. In step it is 4, with
 * the square of the length 16. Noise only adds time, so it measures again while above `enough`.
 */
export async function growth(make: (size: number) => string, enough: number): Promise<number> {
  const small = make(20_000);
  const large = make(80_000);
  let [first, second] = [Infinity, Infinity];
  for (let round = 0; round < 6; round += 1) {
    first = Math.min(first, await milliseconds(() => render(small, { lang: "en" })));
    second = Math.min(second, await milliseconds(() => render(large, { lang: "en" })));
    // Below some milliseconds the clock and the compiler say more than the document.
    if (round > 0 && second / Math.max(first, 4) <= enough) break;
  }
  return second / Math.max(first, 4);
}

/** Bytes after gzip: each stylesheet, and the package's own code without its dependencies, minified. */
export async function sizes(): Promise<Readonly<Record<string, number>>> {
  const path = (name: string): string => fileURLToPath(new URL(`../src/${name}`, import.meta.url));
  const bundle = async (file: string, external = false): Promise<string> => (await promisify(execFile)(
    process.execPath,
    ["build", path(file), "--minify", ...(external ? ["--packages=external"] : [])],
    { maxBuffer: 1 << 26 },
  )).stdout;
  const size = (text: string | Buffer): number => gzipSync(text, { level: 9 }).length;
  return {
    "base.css": size(await readFile(path("styles/base.css"))),
    "theme.css": size(await readFile(path("styles/theme.css"))),
    "variants.css": size(await readFile(path("styles/variants.css"))),
    "own code": size(await bundle("entry.ts", true)),
    contract: size(await bundle("contract/entry.ts")),
    languages: size(await bundle("languages/entry.ts")),
    diagramStyles: size((await Promise.all([
      "base.css", "theme.css", "components/diagram/base.css", "components/diagram/theme.css", "fonts/inter.css",
    ].map(name => readFile(path(name), "utf8")))).join("\n")),
    componentStyles: size((await Promise.all([
      "components/figure/base.css", "components/figure/theme.css", "components/listing/theme.css",
      "components/explore/theme.css", "components/results/theme.css", "components/chart/base.css", "components/chart/theme.css",
      "components/steps/theme.css", "components/walkthrough/theme.css",
      "parts/theme.css", "components/callout/theme.css", "components/tabs/base.css", "components/tabs/theme.css",
    ].map(name => readFile(path(name), "utf8")))).join("\n")),
    inter: (await readFile(path("fonts/inter-latin-wght-normal.woff2"))).length,
    client: size(await bundle("client/entry.ts")),
  };
}

if (import.meta.main) {
  const formulas = "$\\frac{a}{b} + x^2$ ".repeat(200);
  const { time: perTenThousand } = await speed(formulas);
  console.log(`Formula: ${(perTenThousand * formulas.length / 10_000 / 200).toFixed(3)} ms each`);
  for (const [name, make] of Object.entries(ORDINARY)) {
    const { time, relative } = await speed(make(50_000));
    console.log(`${name}: ${time.toFixed(2)} ms for 10,000 characters, ${relative.toFixed(2)} × the reference`);
  }
  for (const [name, make] of Object.entries({ ...ORDINARY, ...HOSTILE })) {
    console.log(`${name}: ${(await growth(make, 0)).toFixed(1)} × the time for 4 × the length`);
  }
  for (const [name, size] of Object.entries(await sizes())) console.log(`${name}: ${size} bytes after gzip`);
}
