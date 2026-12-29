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
  const [base, ink] = await Promise.all([css("document.css"), css("themes/ink.css")]);
  const light = tokens(base, ":where(:root)");
  const dark = new Map([...light, ...tokens(base, ':where([data-color-scheme="dark"])')]);
  const inkLight = new Map([...light, ...tokens(ink, '[data-theme="ink"]')]);
  const themes = {
    light,
    dark,
    inkLight,
    inkDark: new Map([...inkLight, ...tokens(ink, '[data-theme="ink"][data-color-scheme="dark"]')]),
  };
  for (const [name, theme] of Object.entries(themes)) {
    for (const ground of ["--doc-page", "--doc-surface"]) {
      assert.ok(contrast(theme, "--doc-text", ground) >= 7, `${name}: text on ${ground}`);
      assert.ok(contrast(theme, "--doc-muted", ground) >= 4.5, `${name}: muted text on ${ground}`);
    }
    // Lines under links, the focus ring and boxes are not text.
    assert.ok(contrast(theme, "--doc-accent", "--doc-page") >= 3, `${name}: accent`);
  }
});

test("a theme sets tokens that exist, and nothing else", async () => {
  const [base, ink] = await Promise.all([css("document.css"), css("themes/ink.css")]);
  const properties = (sheet: string): readonly string[] =>
    [...sheet.matchAll(/^\s+([\w-]+):/gm)].map(([, name = ""]) => name);
  const known = new Set(properties(base).filter((name) => name.startsWith("--doc-")));
  assert.deepEqual(properties(ink).filter((name) => !known.has(name)), []);
  const used = [...base.matchAll(/var\((--[\w-]+)/g)].map(([, name = ""]) => name);
  assert.deepEqual(used.filter((name) => !known.has(name)), []);
});

test("the stylesheet loads nothing and stays cheap to scroll", async () => {
  for (const sheet of [await css("document.css"), await css("themes/ink.css")]) {
    assert.doesNotMatch(sheet, /@import|url\(|filter\s*:|blend-mode/);
  }
});
