import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMermaid } from "mermaid";
import { toHtml } from "../src/core/html.ts";
import { diagram } from "../src/components/diagram/diagram.ts";
import { toneOf } from "../src/components/diagram/diagram.domain.ts";
import { compare, type Content, type Drawn, readSource, shown } from "../src/components/diagram/diagram-model.ts";
import { EXAMPLES } from "./diagram-examples.ts";

const input = (source: string) => ({ props: { source }, lang: "en" });
const prepareDiagram = (source: string) => diagram.prepare(input(source));
const describeDiagram = (source: string) => diagram.describe(input(source));
const examples = Object.entries(EXAMPLES).filter(([name]) => name !== "broken");
const html = async (source: string): Promise<string> => {
  const { data } = await prepareDiagram(source);
  assert.ok(data);
  return toHtml({ children: [diagram.view({
    root: { "data-block": "b1" }, props: { source }, data, labels: diagram.labels.en,
    slot: () => assert.fail("A diagram has no slots"),
  })] });
};
const errors = async (source: string): Promise<readonly string[]> => (await prepareDiagram(source)).problems.filter((problem) => problem.level === "error").map((problem) => problem.code);

// SHA-256 of the concatenated SVGs in the invented prototype fixtures at 8c2df12.
// Undo only the token namespace change. This also pins order, paths and text runs.
const original: Readonly<Record<string, string>> = {
  "flowchart": "78a7df03081907b688c64b67ba272ca062ab295a2a237846277d9e05558b8d35",
  "sequence": "609108b0ec3dd79adc21feaab02ed50c228e2aa7bb18e73babb1908b8f03965e",
  "state": "3a1862978250308734167b7195bc5ca686e21267a2bbac16d36d8279c3219202",
  "class": "7d920f0e0c00544fb5d13892f4e3cb719c544ff2e2e5730a1e1cd4b21842787d",
  "er": "479e4bcccf40bb7a07cdaaf25155b83fde68e722b7231e40aa8cd716ccaf2709",
  "timeline": "59b565f80858e72bb3c74ad46a1b57f99afcedee81e6a20759f3ef639d988f40",
  "subgraphs": "c3121c5e5c6eba44fc921cb4b59c389874427de83f5ebcbe5a656d9f65877d30",
  "chinese": "b74ad4a5982323c03bce081fb9fcd3b26f8c9beb1bb2b9812f173b1b9bf98b9a",
  "wide": "7bd23803b4cd6a4d48f0fe338fe1cffe4c77c1ca06338b64d225d975b6a7d553",
  "tall": "f69f2835bc8ea74b6c0d99784f6de1fd97e7acfa8cbdbb0e2f089ef1e1b4cc5e"
};

test("both drawings equal the prototype under concurrent preparation", async () => {
  await Promise.all(examples.map(async ([name, source]) => {
    const { data, problems, resources } = await prepareDiagram(source);
    assert.deepEqual(resources, []);
    assert.ok(data, JSON.stringify(problems));
    const svg = (data.narrow ?? "") + data.wide;
    assert.doesNotMatch(svg, /(?:var\(|;|")--(?!doc-)[\w-]+/);
    assert.equal(createHash("sha256").update(svg.replaceAll("--doc-", "--")).digest("hex"), original[name], name);
    const page = (await html(source)).replaceAll("--doc-", "--");
    const actual = [...page.matchAll(/<svg .*?<\/svg>/gs)].map(([drawing]) => drawing).join("");
    // Compare every geometry, target and word after expanding the fixed paint classes.
    const expanded = actual.replace(/<svg .*?<\/svg>/gs, drawing => {
      const rules = new Map([...drawing.matchAll(/:where\(\.dg-svg \.(dg-\w+)\)\{([^}]+)\}/g)]
        .map(([, key, css]) => [key, css!.split(";").map(pair => {
          const [property, value] = pair.split(":");
          return ' ' + property + '="' + value + '"';
        }).join("")]));
      return drawing.replace(/<style data-chrome="">[^<]*<\/style>/g, "")
        .replace(/ class="([^"]*?)(dg-box|dg-tip)"/g, (_, other: string, key: string) =>
          (other ? ' class="' + other.trim() + '"' : "") + rules.get(key));
    });
    const ordered = (s: string) => s.replace(/<[a-z]+ [^>]*>/gi, tag => tag.split(" ")[0] +
      (tag.match(/ [\w:-]+="[^"]*"/g) ?? []).sort().join("") + ">");
    assert.equal(ordered(expanded), ordered(svg.replaceAll("--doc-", "--").replace(/ data-id="[^"]*"/g, "").replace(/<([a-z]+)([^>]*?)\/>/gi, "<$1$2></$1>")));
  }));
});

test("the renderer receives text and a relative error on a broken source", async () => {
  for (const source of ["", EXAMPLES.broken]) {
    const result = await describeDiagram(source);
    assert.equal(result.text, source);
    assert.equal(result.problems[0]?.level, "error");
    assert.equal((await prepareDiagram(source)).data, null);
  }
  assert.equal((await describeDiagram("flowchart TD\n A[unfinished")).problems[0]?.line, 2);
});

test("a style for an unknown node is information on the author's line", async () => {
  const { data, problems } = await prepareDiagram("flowchart TD\n A --> B\n style C fill:#fff");
  assert.ok(data);
  assert.deepEqual(problems.map(({ level, line, code }) => [level, line, code]), [["information", 3, "STYLE_UNKNOWN_NODE"]]);
});

test("loading the definition alone leaves Mermaid unloaded", () => {
  const file = new URL("../src/components/diagram/diagram.ts", import.meta.url);
  const program = `
    const { diagram } = await import(${JSON.stringify(file.href)});
    const loaded = () => Object.keys(require.cache).some(path => path.includes("/mermaid/"));
    console.log(loaded());
    await diagram.describe({ props: { source: "flowchart TD; A --> B" }, lang: "en" });
    console.log(loaded());
  `;
  assert.equal(execFileSync(process.execPath, ["-e", program], { encoding: "utf8" }).trim(), "false\ntrue");
});

test("a decision has pointed ends", async () => {
  const points = /<polygon points="([^"]+)"/.exec(await html(EXAMPLES.flowchart));
  assert.equal(points?.[1]?.trim().split(/\s+/).length, 6);
});

test("a chain runs sideways on a desktop and down on a phone", async () => {
  const { data } = await prepareDiagram("flowchart LR\n A[Clouds] --> B[Rain] --> C[Streams] --> D[River] --> E[Sea]");
  assert.ok(data?.narrow);
  const shape = (svg: string): number => {
    const box = /viewBox="\S+ \S+ (\S+) (\S+)"/.exec(svg);
    return Number(box?.[1]) / Number(box?.[2]);
  };
  assert.ok(shape(data.wide) > 3);
  assert.ok(shape(data.narrow) < 1);
});

// ── Nothing is lost ───────────────────────────────────────────────────────

/** Labels that other engines cut, or that Mermaid 11 takes for HTML. */
const HARD: Readonly<Record<string, readonly [source: string, words: readonly string[]]>> = {
  "a bracket inside quotes": ['flowchart TD\n A["Berth [A1]"] -->|"a]b"| B["x (y) {z} | w"]', ["Berth [A1]", "a]b", "x (y) {z} | w"]],
  "a word in angle brackets": ['flowchart TD\n A["Tide <date> chart"] --> B["Boat&lt;Sail&gt;"]', ["Tide <date> chart", "Boat<Sail>"]],
  "a label on a dotted line": ["flowchart TD\n A -. id=boat_1 .-> B\n A -.->|fail| B", ["id=boat_1", "fail"]],
  "conditions, notes and boxes of a sequence": ["sequenceDiagram\n box Dock\n participant A as Al\n end\n participant B\n alt free\n A->>B: go\n else full\n B-->>A: wait\n end\n loop every hour\n A->>A: check\n end\n Note over A,B: Channel 11", ["Dock", "Al", "free", "full", "every hour", "check", "Channel 11"]],
  "members and counts of a class": ['classDiagram\n class A~T~ {\n <<interface>>\n -List~T~ items\n +run(x) void\n }\n A "1" o-- "many" B : has', ["«interface»", "A<T>", "-List<T> items", "+run(x) : void", "1", "many", "has"]],
  "rows of an entity": ['erDiagram\n A ||--o{ B : has\n A {\n string id PK "the key"\n }', ["string", "id", "PK", "the key", "has"]],
  "a composite state and its note": ["stateDiagram-v2\n [*] --> P\n state P {\n a: First\n a --> b: go\n }\n note right of P: Watch out", ["First", "go", "Watch out"]],
};

for (const [name, [source, words]] of Object.entries(HARD)) {
  test(`draws and describes ${name}`, async () => {
    assert.deepEqual(await errors(source), []);
    const { text } = await describeDiagram(source);
    for (const word of words) assert.ok(text.includes(word), `${word} is not in: ${text}`);
  });
}

const boat: Content = {
  kind: "flowchart",
  title: "",
  parts: [
    { ast: "n:A", key: "node:A", label: "Tide" },
    { ast: "n:B", key: "node:B", label: "Boat" },
    { ast: "e:A>B", key: "edge:A>B", label: "lifts", ends: ["n:A", "n:B"], heads: 1, line: "normal" },
  ],
  loose: ["when high"],
  statements: [],
};
type Shape = NonNullable<ReturnType<Drawn["parts"]["get"]>>;
const shape = (words: string, more: Partial<Shape> = {}): Shape => ({ words, heads: 0, line: "normal", box: null, ends: [], ...more });
const faithful = new Map<string, Shape>([
  ["n:A", shape("Tide", { box: [0, 0, 80, 40] })],
  ["n:B", shape("Boat", { box: [0, 100, 80, 140] })],
  ["e:A>B", shape("lifts", { heads: 1, ends: [[40, 40], [40, 95]] })],
]);
const verdict = (change: (parts: Map<string, Shape>) => void, words = "Tide Boat lifts when high"): readonly string[] => {
  const parts = new Map(faithful);
  change(parts);
  return compare(boat, { parts, words }).map((problem) => problem.code);
};

test("the comparison accepts a faithful drawing and names each kind of loss", () => {
  assert.deepEqual(verdict(() => {}), []);
  assert.deepEqual(verdict((parts) => parts.delete("n:B")), ["DIAGRAM_PART_LOST"]);
  assert.deepEqual(verdict((parts) => parts.set("n:B", shape("Boa"))), ["DIAGRAM_TEXT_DIFFERS"]);
  assert.deepEqual(verdict((parts) => parts.set("n:C", shape("Quay"))), ["DIAGRAM_PART_ADDED"]);
  assert.deepEqual(verdict((parts) => parts.set("e:A>B", shape("lifts", { ends: [[40, 40], [40, 95]] }))), ["DIAGRAM_HEADS_DIFFER"]);
  assert.deepEqual(verdict((parts) => parts.set("e:A>B", shape("lifts", { heads: 1, line: "dotted", ends: [[40, 40], [40, 95]] }))), ["DIAGRAM_LINE_DIFFERS"]);
  assert.deepEqual(verdict((parts) => parts.set("e:A>B", shape("lifts", { heads: 1, ends: [[40, 95], [40, 40]] }))), ["DIAGRAM_EDGE_ASTRAY"]);
  assert.deepEqual(verdict((parts) => parts.set("e:A>B", shape("lifts", { heads: 1 }))), ["DIAGRAM_EDGE_ASTRAY"]);
  assert.deepEqual(verdict(() => {}, "Tide Boat lifts"), ["DIAGRAM_TEXT_LOST"]);
});

test("a kind without a comparison is not drawn", async () => {
  const source = 'pie\n "Tides" : 3\n "Boats" : 1';
  assert.deepEqual(await errors(source), ["DIAGRAM_NOT_DRAWN"]);
  assert.equal((await prepareDiagram(source)).data, null);
});

test("a word in angle brackets is kept, a formatting tag is not", () => {
  assert.equal(shown("<b>Tide <date></b><br/>x &lt;T&gt; #35;1"), "Tide <date> x <T> #1");
});

// ── The contract ──────────────────────────────────────────────────────────

test("targets and text follow the source, parallel edges included", async () => {
  const source = "flowchart TD\n A[One] --> B[Two]\n A -->|again| B\n subgraph g[Group]\n C[Alone]\n end";
  const { text, targets } = await describeDiagram(source);
  assert.deepEqual(targets.map((target) => target.key), ["node:A", "node:B", "node:C", "edge:A>B", "edge:A>B#2", "group:g"]);
  assert.equal(text, "One → Two; One → Two: again; Alone; Group: Alone");
  const page = await html(source);
  for (const { key } of targets) assert.ok(page.includes(`data-target="${key.replace(">", "&gt;")}"`), key);
});

test("the view puts the block's attributes on its outermost element and holds no id", async () => {
  for (const [name, source] of examples) {
    const page = await html(source);
    assert.match(page, /^<figure data-block="b1" class="dg"/);
    assert.doesNotMatch(page, /\sid="/, name);
  }
});

test("nothing is active, and nothing is loaded from anywhere", async () => {
  for (const [name, source] of examples) assert.doesNotMatch(await html(source), /<script|<foreignObject|<image|@import|url\(|\son\w+="|(?:href|src)="/i, name);
  const drawing = await html(EXAMPLES.flowchart);
  assert.match(drawing, /<style data-chrome="">:where\(\.dg-svg \.dg-/);
  assert.doesNotMatch(drawing, /data-id=/);
  const hostile = await html('flowchart TD\n A["<img src=x onerror=alert(1)>"] --> B\n click A "javascript:alert(1)"');
  assert.doesNotMatch(hostile, /<img|<a |href=/i);
});

test("the drawing keeps the engine's font and reserves its size", async () => {
  const root = /<svg [^>]*>/.exec(await html(EXAMPLES.flowchart))?.[0] ?? "";
  for (const part of [/ font-family="/, / font-size="/, / viewBox="/, / width="\d+" height="\d+"/, /--doc-dg-w:\d+px/, / aria-hidden="true"/]) assert.match(root, part);
});

test("styles are local and use only document tokens", async () => {
  for (const file of ["base", "theme"]) {
    const css = await readFile(new URL(`../src/components/diagram/${file}.css`, import.meta.url), "utf8");
    assert.doesNotMatch(css, /url\(|@import|--(?!doc-)[\w-]+|!important/);
  }
});

test("the same input draws the same bytes", async () => {
  assert.equal(await html(EXAMPLES.subgraphs), await html(EXAMPLES.subgraphs));
});

test("reading a source does not depend on drawing it", async () => {
  const content = await readSource(createMermaid(), EXAMPLES.flowchart);
  assert.deepEqual(content.parts.filter((part) => part.ends).map((part) => part.line), ["normal", "normal", "normal", "dotted", "thick"]);
});

test("a colour keeps its hue and leaves its lightness to the theme", () => {
  const green = toneOf("#d4edda");
  assert.ok(green && green.hue > 130 && green.hue < 170 && green.depth < 0.2);
  const [pale, white] = [toneOf("#e3f2fd"), toneOf("#fafafa")];
  assert.ok(pale && white && pale.chroma >= 0.04 && white.chroma < 0.012, "a pale tint stays a colour, grey stays grey");
  assert.equal(toneOf("none"), null);
  assert.equal(toneOf("var(--x)"), null);
});
