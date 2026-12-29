import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const css = async (name: string): Promise<string> =>
  (await readFile(new URL(`../src/styles/${name}`, import.meta.url), "utf8")).replace(/\/\*.*?\*\//gs, "");

type Tokens = ReadonlyMap<string, string>;

/** The tokens that the rules with this selector set. */
const tokens = (sheet: string, selector: string): Tokens =>
  new Map(
    [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, name = ""]) => name.trim() === selector)
      .flatMap(([, , body = ""]) => [...body.matchAll(/(--doc-[\w-]+):\s*([^;]+);/g)])
      .map(([, name = "", value = ""]) => [name, value]),
  );

function luminance(tokens: Tokens, name: string): number {
  const hex = /^#([0-9a-f]{6})$/.exec(tokens.get(name) ?? "")?.[1];
  assert.ok(hex, `${name} is a plain colour`);
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((at) => {
    const part = parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(tokens: Tokens, a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(tokens, a), luminance(tokens, b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

test("text is readable in every theme, light and dark", async () => {
  const [base, ink] = await Promise.all([css("theme.css"), css("ink.css")]);
  const light = tokens(base, ":where(:root)");
  const dark = new Map([...light, ...tokens(base, ':where([data-color-scheme="dark"])')]);
  const inkLight = new Map([...light, ...tokens(ink, '[data-theme="ink"]')]);
  const themes = {
    light,
    dark,
    inkLight,
    inkDark: new Map([...dark, ...tokens(ink, '[data-theme="ink"]'), ...tokens(ink, '[data-theme="ink"][data-color-scheme="dark"]')]),
  };
  for (const [name, theme] of Object.entries(themes)) {
    for (const ground of ["--doc-page", "--doc-surface"]) {
      assert.ok(contrast(theme, "--doc-text", ground) >= 7, `${name}: text on ${ground}`);
      assert.ok(contrast(theme, "--doc-muted", ground) >= 4.5, `${name}: muted text on ${ground}`);
    }
    for (const ground of ["--doc-surface", "--doc-code-mark"]) {
      for (const token of ["comment", "keyword", "string", "constant", "entity", "variable"]) {
        assert.ok(contrast(theme, "--doc-code-" + token, ground) >= 4.5, name + ": " + token);
      }
    }
    // Lines under links, the focus ring and boxes are not text.
    assert.ok(contrast(theme, "--doc-accent", "--doc-page") >= 3, `${name}: accent`);
  }
});

const FILES = ["base.css", "theme.css", "ink.css", "variants.css"];

test("a theme sets tokens that exist, and nothing else", async () => {
  const [base, theme, ink] = await Promise.all([css("base.css"), css("theme.css"), css("ink.css")]);
  const properties = (sheet: string): readonly string[] =>
    [...sheet.matchAll(/^\s+([\w-]+):/gm)].map(([, name = ""]) => name);
  // A token without a value of its own has a fallback where it is used.
  const optional = [...theme.matchAll(/var\((--doc-[\w-]+),/g)].map(([, name = ""]) => name);
  const known = new Set([...properties(theme).filter((name) => name.startsWith("--doc-")), ...optional]);
  assert.deepEqual(properties(ink).filter((name) => !known.has(name)), []);
  const used = [...theme.matchAll(/var\((--[\w-]+)\)/g)].map(([, name = ""]) => name);
  assert.deepEqual(used.filter((name) => !known.has(name)), []);
  const shown = new Set([...used, ...optional]);
  // For cards, frames and callouts, which components bring.
  const waiting = ["--doc-warning", "--doc-page", "--doc-corner", "--doc-corner-s"];
  assert.deepEqual([...known].filter((name) => !shown.has(name) && !waiting.includes(name)), []);
  assert.doesNotMatch(base, /var\(/);
});

test("base.css has no colour, font or spacing", async () => {
  const properties = new Set([...(await css("base.css")).matchAll(/^\s+([\w-]+):/gm)].map(([, name = ""]) => name));
  assert.deepEqual([...properties].filter((name) => /color|background|font|margin|padding|border|line-height/.test(name)), []);
});

test("the stylesheets load nothing and stay cheap to scroll", async () => {
  for (const sheet of await Promise.all(FILES.map(css))) {
    assert.doesNotMatch(sheet, /@import|url\(|filter\s*:|blend-mode|!important/);
  }
});

/** A selector list, cut at the commas outside parentheses. */
function selectors(list: string): readonly string[] {
  let depth = 0;
  let from = 0;
  const found: string[] = [];
  for (const [at, sign] of [...list].entries()) {
    if (sign === "(") depth += 1;
    if (sign === ")") depth -= 1;
    if (sign === "," && depth === 0) {
      found.push(list.slice(from, at).trim());
      from = at + 1;
    }
  }
  return [...found, list.slice(from).trim()];
}

/** What is left of a selector without its `:where(…)`, which count nothing. */
function counted(selector: string): string {
  const start = selector.indexOf(":where(");
  if (start < 0) return selector.replace(/[\s>+~]+/g, " ").trim();
  let depth = 0;
  let end = start + ":where".length;
  do {
    if (selector[end] === "(") depth += 1;
    if (selector[end] === ")") depth -= 1;
    end += 1;
  } while (depth > 0);
  return counted(selector.slice(0, start) + selector.slice(end));
}

test("every rule counts as one element at most, so any class of a host wins", async () => {
  for (const name of ["base.css", "theme.css", "variants.css", "../parts/theme.css", "../components/callout/theme.css", "../components/tabs/theme.css", "../components/tabs/base.css", "../components/explore/theme.css", "../components/chart/theme.css", "../components/results/theme.css", "../components/steps/theme.css", "../components/walkthrough/theme.css",
    "../components/listing/theme.css", "../components/figure/base.css", "../components/figure/theme.css"]) {
    const lists = [...(await css(name)).matchAll(/([^{};]+)\{/g)].map(([, list = ""]) => list.trim())
      .filter((list) => !list.startsWith("@"));
    assert.ok(lists.length >= 5 && lists.every((list) => list.startsWith(":where(")), name);
    for (const selector of lists.flatMap(selectors)) {
      const parts = counted(selector).split(" ").filter((part) => part !== "");
      // One element, or a choice of elements; the marker of a list item is a part of it.
      const isOne = (part: string): boolean => part === "::marker" || part === "::before" || part === "::details-content" ||
        /^[a-z][a-z0-9]*(?:::marker)?$/.test(part) || /^:is\([a-z0-9, ]+\)$/.test(part);
      const joined = counted(selector).replace(/,\s+/g, ",");
      assert.ok(parts.length === 0 || isOne(joined), `${name}: ${selector} counts ${joined}`);
    }
  }
  assert.equal(counted(":where(.doc:is(a)) h2"), "h2");
  assert.equal(counted(":where(.doc) .a > b"), ".a b");
});
