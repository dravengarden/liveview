import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Window } from "happy-dom";
import { render } from "../src/entry.ts";
import { type CodeLanguage, languages } from "../src/languages/entry.ts";

const example = (body: string, info = "ts") => "```" + info + "\n" + body + "\n```";

test("syntax, labels and marked lines leave code text and ids intact", async () => {
  const body = "\n\tconst label = '<b>&';  \n\n// 纸\n";
  const page = await render(example(body, 'ts title="fold <here>" {1,3-4}'), { lang: "en" });
  const { document } = new Window();
  document.body.innerHTML = page.html;
  assert.equal(document.querySelector("pre")?.textContent, body);
  assert.equal(document.querySelector("figcaption span")?.textContent, "fold <here>");
  assert.equal(document.querySelector("button[data-chrome]")?.hasAttribute("hidden"), true);
  assert.equal(document.querySelector('[data-token="keyword"]')?.textContent, "const");
  assert.deepEqual([...document.querySelectorAll("[data-marked]")].map(n => n.getAttribute("data-target")),
    ["line:1", "line:3", "line:4"]);
  assert.equal(document.querySelectorAll("[data-target]").length, 5);
  assert.equal(page.blocks.blocks[0]?.text, body);
  for (const name of ["Julia", "cpp", "glsl", "nonsense", ""]) {
    const plain = await render(example(body, name), { lang: "en" });
    assert.deepEqual(plain.blocks, page.blocks);
    assert.deepEqual(plain.problems.map(p => p.level), name ? ["information"] : []);
    assert.ok(plain.html.includes(`data-code="${name}"`));
    assert.doesNotMatch(plain.html, /data-token/);
  }
});

test("one entry adds a language, with no registry or lexer state shared by name", async () => {
  const invented: CodeLanguage = {
    name: "paper", aliases: ["pp"], label: "Paper", licence: "MIT",
    grammar: async () => [{
      name: "paper", scopeName: "source.paper", patterns: [{ match: "fold", name: "keyword.fold" }],
      repository: {},
    }],
  };
  const custom = (language: CodeLanguage) => render(example("fold", "pp"), { lang: "en", languages: [language] });
  const [a, b] = await Promise.all([custom(invented), custom(invented)]);
  assert.deepEqual(a, b);
  assert.match(a.html, /data-token="keyword">fold/);
  assert.doesNotMatch((await render(example("fold", "pp"), { lang: "en" })).html, /data-token/);
  await assert.rejects(custom({ ...invented, licence: "GPL-3.0" }), /licence/);
});

test("all registered grammars including embedded dependencies have an allowed notice", { timeout: 60_000 }, async () => {
  const notices = await readFile(new URL("../THIRD-PARTY-NOTICES", import.meta.url), "utf8");
  const licences = new Map<string, string>();
  for (const section of notices.split(/^Files: +/m).slice(1)) {
    const licence = /^SPDX: +(.+)$/m.exec(section)?.[1];
    assert.ok(licence);
    for (const file of section.split("\n")[0]!.split(", ")) {
      // The CUE authors include the MIT text under NOASSERTION.
      const cue = file === "cue.json" && licence === "NOASSERTION" && section.includes("MIT License");
      licences.set(file, cue ? "MIT" : licence);
    }
  }
  for (const entry of languages) {
    const sample = await render(example("x = 1", entry.name), { lang: "en" });
    assert.deepEqual(sample.problems, [], entry.name);
    assert.equal(licences.get(entry.name + ".json"), entry.licence, entry.name);
    for (const grammar of await entry.grammar()) {
      const licence = licences.get(grammar.name + ".json");
      assert.ok(licence, grammar.name);
      await render(example("", ""), { lang: "en", languages: [{ ...entry, licence }] });
    }
  }
});

test("a curl body has its own grammar inside one unchanged shell block", async () => {
  const body = "curl -X POST \\\n  --data-raw '{\n  \"count\": 42\n}'";
  const page = await render(example(body, "bash"), { lang: "zh" });
  assert.deepEqual(page.blocks.blocks.map(b => b.text), [body]);
  assert.match(page.html, /data-token="constant">42/);
  assert.equal(page.html.match(/data-target=/g)?.length, 4);
});

test("prose and unknown fences skip compilation, and concurrent calls reuse a grammar", async () => {
  let loads = 0;
  const sample: CodeLanguage = {
    name: "fold", aliases: [], label: "Fold", licence: "MIT",
    grammar: async () => {
      loads++;
      return [{ name: "fold", scopeName: "source.fold", repository: {},
        patterns: [{ begin: "<", end: ">", name: "string" }] }];
    },
  };
  const options = { lang: "en", languages: [sample] };
  await render("paper", options);
  await render(example("paper", "card"), options);
  assert.equal(loads, 0);
  const [opening, next] = await Promise.all([
    render(example("<paper", "fold"), options), render(example("paper", "fold"), options),
  ]);
  assert.equal(loads, 1);
  assert.match(opening.html, /data-token="string"/);
  assert.doesNotMatch(next.html, /data-token/);
});
