// One HTML file that shows a document in every theme, without a server or network.

import { readFile } from "node:fs/promises";
import { mathResources } from "../src/core/math-resources.ts";
import type { RenderResult } from "../src/core/render.ts";
import { interResources } from "../src/fonts/entry.ts";
import { clientScript } from "./client.ts";

const styles = new URL("../src/styles/", import.meta.url);

/** Only for the page around the document. */
const PAGE_CSS = `
body { margin: 0; background: var(--doc-page); }
main { max-width: 44rem; margin: 0 auto; padding: 2.5rem 1.25rem 5rem; }
nav, body > aside { font: 0.8125rem/1.5 system-ui, sans-serif; color: var(--doc-muted); }
nav { display: flex; gap: 0.5rem; padding: 0.5rem 1.25rem; border-bottom: 1px solid var(--doc-line); }
nav button { min-height: 2.5rem; padding: 0 0.9rem; border: var(--doc-edge); border-radius: var(--doc-corner-xs); background: var(--doc-surface); color: var(--doc-text); font: inherit; }
body > aside { max-width: 44rem; margin: 0 auto; padding: 0 1.25rem 3rem; }
[data-bare] body > :is(nav, aside) { display: none; }
`;

/** `#theme=ink&scheme=dark&bare` opens it that way; `bare` hides the buttons. */
const PAGE_SCRIPT = `
const page = document.documentElement;
const asked = new URLSearchParams(location.hash.slice(1));
const show = (theme, scheme) => { page.dataset.theme = theme; page.dataset.colorScheme = scheme; page.style.colorScheme = scheme; };
show(asked.get("theme") ?? "default", asked.get("scheme") ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
if (asked.has("bare")) page.dataset.bare = "";
document.getElementById("theme").onclick = () => show(page.dataset.theme === "ink" ? "default" : "ink", page.dataset.colorScheme);
document.getElementById("scheme").onclick = () => show(page.dataset.theme, page.dataset.colorScheme === "dark" ? "light" : "dark");
`;

export interface PreviewOptions {
  /** A `data:` address for each `src` in the page that has a file. */
  readonly images?: ReadonlyMap<string, string>;
  /** Only `base.css`, to see what is left without a theme. */
  readonly baseOnly?: boolean;
  /** Rules of an imagined host, after the package's own. */
  readonly hostCss?: string;
}

export async function previewPage(
  result: RenderResult,
  { images = new Map(), baseOnly = false, hostCss = "" }: PreviewOptions = {},
): Promise<string> {
  const names = baseOnly ? ["base.css"] : ["base.css", "theme.css", "ink.css"];
  const css = await Promise.all(names.map((name) => readFile(new URL(name, styles), "utf8")));
  const { html, title, blocks, problems } = result;
  if (html.includes('data-component="figure@1"')) {
    css.push(await readFile(new URL("../components/figure/base.css", styles), "utf8"));
    if (!baseOnly) css.push(await readFile(new URL("../components/figure/theme.css", styles), "utf8"));
  }
  if (!baseOnly && html.includes('data-component="listing@1"')) {
    css.push(await readFile(new URL("../components/listing/theme.css", styles), "utf8"));
  }
  if (!baseOnly && /data-(?:steps|guide)=/.test(html)) {
    css.push(await readFile(new URL("../components/steps/theme.css", styles), "utf8"));
    if (html.includes('data-component="walkthrough@1"')) css.push(await readFile(new URL("../components/walkthrough/theme.css", styles), "utf8"));
  }
  if (html.includes('data-component="tabs@1"')) {
    css.push(await readFile(new URL("../components/tabs/base.css", styles), "utf8"));
    if (!baseOnly) css.push(await readFile(new URL("../components/tabs/theme.css", styles), "utf8"));
  }
  if (html.includes('data-component="chart@1"')) {
    css.push(await readFile(new URL("../components/chart/base.css", styles), "utf8"));
  }
  for (const name of ["explore", "results", "chart"]) {
    if (!baseOnly && html.includes('data-component="' + name + '@1"')) {
      css.push(await readFile(new URL("../components/" + name + "/theme.css", styles), "utf8"));
    }
  }
  if (!baseOnly && /data-(?:tone|disclosure|header)=/.test(html)) {
    css.push(await readFile(new URL("../parts/theme.css", styles), "utf8"));
    css.push(await readFile(new URL("../components/callout/theme.css", styles), "utf8"));
  }
  if (html.includes('data-component="diagram@1"')) {
    const diagram = new URL("../src/components/diagram/", import.meta.url);
    css.push(await readFile(new URL("base.css", diagram), "utf8"));
    if (!baseOnly) {
      const font = await readFile(new URL(import.meta.resolve(interResources[1])));
      const face = await readFile(new URL(import.meta.resolve(interResources[0])), "utf8");
      css.push(face.replace("./inter-latin-wght-normal.woff2", "data:font/woff2;base64," + font.toString("base64")));
      css.push(await readFile(new URL("theme.css", diagram), "utf8"));
    }
  }
  if (html.includes("data-formula=")) css.push(await mathCss());
  return `<!doctype html>
<html lang="${escapeHtml(blocks.lang)}" data-theme="default" data-color-scheme="light">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title ?? "Document")}</title>
<style>${[...css, PAGE_CSS, hostCss].join("\n")}</style>
<nav><button id="theme">Theme</button><button id="scheme">Light or dark</button></nav>
<main><article class="doc">
${html.replace(/(<img src=")([^"]*)/g, (_, tag: string, src: string) => tag + (images.get(src) ?? src))}
</article></main>
<aside>${blocks.blocks.length} blocks, ${problems.length} problems<ul>${
    problems.map(({ level, code, message, line, column }) =>
      `<li>${escapeHtml(`${level}, line ${line}, column ${column}: ${message} (${code})`)}</li>`
    ).join("")
  }</ul></aside>
<script>${PAGE_SCRIPT}</script>${/data-(?:copy-code|component)=/.test(html) ? `<script type="module">${await clientScript(html)} enhance(document.querySelector(".doc"));</script>` : ""}
</html>
`;
}

const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

/** A preview is a single file, so embed the modern format of each face. */
async function mathCss(): Promise<string> {
  const css = await readFile(new URL(import.meta.resolve(mathResources[0])), "utf8");
  const fonts = new Map(await Promise.all(mathResources.filter((path) => path.endsWith(".woff2")).map(async (path) => {
    const bytes = await readFile(new URL(import.meta.resolve(path)));
    return [path, bytes.toString("base64")] as const;
  })));
  return css.replace(/src:url\((fonts\/[^)]+\.woff2)\)[^}]+/g, (_, path: string) =>
    `src:url(data:font/woff2;base64,${fonts.get("katex/dist/" + path)}) format("woff2")`);
}
