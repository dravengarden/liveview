// Documents beyond what a person writes: they lose their form, never their text.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { render } from "../src/entry.ts";
import { HOSTILE, ORDINARY } from "./bench.ts";

const unsupported = async (source: string): Promise<{ readonly text: string; readonly problems: number; readonly html: string }> => {
  const { blocks, problems, html } = await render(source, { lang: "en" });
  return {
    text: blocks.blocks.map(({ text }) => text).join(""),
    problems: problems.filter(({ code }) => code === "unsupported").length,
    html,
  };
};

test("marks beyond a limit are text, and one error says so", async () => {
  for (
    const [part, allowed, sign, element] of [
      ["*a* ", 1000, "*", "<em>"], ["[a](b) ", 5000, "[", "<a "], ["![a](b) ", 5000, "!", "<img "], ["a<!-- b -->", 100, "<", "a"],
    ] as const
  ) {
    const within = await unsupported(part.repeat(allowed));
    assert.deepEqual([within.problems, within.text.includes(sign)], [0, false], part);
    const beyond = await unsupported(part.repeat(allowed + 10));
    assert.deepEqual([beyond.problems, beyond.text.split(sign).length > 10], [1, true], part);
    assert.equal(beyond.html.split(element).length, within.html.split(element).length + (element === "a" ? 10 : 0), part);
  }
  const ticks = "`".repeat(100);
  assert.deepEqual(await unsupported(`x ${ticks}a${ticks}`).then(({ text, problems }) => [text, problems]), ["x a", 0]);
  assert.deepEqual(await unsupported(`x \`${ticks}a\`${ticks}`).then(({ text, problems }) => [text, problems]), [`x \`${ticks}a\`${ticks}`, 1]);
});

test("a limit counts within one paragraph", async () => {
  assert.equal((await unsupported(`${"*a* ".repeat(900)}\n\n`.repeat(3))).problems, 0);
});

test("blocks inside too many others are shown as typed", async () => {
  assert.equal((await unsupported(`${"> ".repeat(90)}a`)).problems, 0);
  for (const source of [`${"> ".repeat(100)}a`, `${">".repeat(5000)}a`, `${"+ ".repeat(5000)}a`, `${"1. ".repeat(5000)}a`]) {
    const { problems, text, html } = await unsupported(source);
    assert.ok(problems > 0, source.slice(0, 4));
    assert.ok(text.endsWith("a"));
    assert.ok(!html.includes("<blockquote") && !html.includes("<li"));
  }
});

test("quotes and lists go on over their lines", async () => {
  const { html } = await render("> a\n> b\n>\n> - c\n>   d\n> - e\n\n1. f\n2. g\n\n   h\n3. i\n", { lang: "en" });
  const count = (tag: string): number => html.split(`<${tag}`).length - 1;
  assert.deepEqual(["blockquote", "ul", "ol", "li"].map(count), [1, 1, 1, 5]);
});

test("short rows are filled in up to a limit", async () => {
  const table = (rows: number): string => `${"|a".repeat(1000)}|\n${"|-".repeat(1000)}|\n${"|b|\n".repeat(rows)}`;
  const cells = async (rows: number): Promise<readonly [number, number]> => {
    const { html, problems } = await unsupported(table(rows));
    return [html.split("<td").length - 1, problems];
  };
  assert.deepEqual(await cells(100), [100_000, 0]);
  assert.deepEqual(await cells(110), [100_010, 1]);
});

test("the same document gives the same page in any order and in several workers", { timeout: 60_000 }, async () => {
  const documents = Object.values({ ...ORDINARY, ...HOSTILE }).map((make) => make(3000));
  const page = async (source: string): Promise<string> => JSON.stringify(await render(source, { lang: "en" }));
  const expected: string[] = [];
  for (const source of documents) expected.push(await page(source));
  assert.deepEqual((await Promise.all(documents.toReversed().map(page))).toReversed(), expected);

  const work = (first: number): Promise<readonly string[]> =>
    new Promise((resolve, reject) => {
      const worker = new Worker(new URL("./render-worker.ts", import.meta.url), { workerData: { documents, first } });
      worker.once("message", resolve);
      worker.once("error", reject);
    });
  for (const pages of await Promise.all([0, 7, 14, 21].map(work))) assert.deepEqual(pages, expected);
});
