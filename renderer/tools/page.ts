// just renderer-page <file> [--lang <tag>] [--out <file>]
// Renders a Markdown file to one HTML page, by default in the user's cache folder:
// the temporary folder of a development shell goes with the shell.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { render } from "../src/core/render.ts";
import { previewPage } from "./preview-page.ts";

const { values, positionals: [file] } = parseArgs({
  allowPositionals: true,
  options: { lang: { type: "string" }, out: { type: "string" } },
});
if (file === undefined) {
  console.error("usage: just renderer-page <file> [--lang <tag>] [--out <file>]");
  process.exit(2);
}
// `book/zh/chapter.md` and `article.zh.md` name their language.
const lang = values.lang ?? /[/.](en|zh)(?:\.md$|\/[^/]*$)/.exec(resolve(file))?.[1] ?? "en";
const result = await render(await readFile(file, "utf8"), { lang });
const out = resolve(
  values.out ?? join(
    process.env["XDG_CACHE_HOME"] || join(homedir(), ".cache"),
    "liveview-renderer",
    `${basename(file).replace(/\.md$/, "")}.${lang}.html`,
  ),
);
await mkdir(dirname(out), { recursive: true });
await writeFile(out, await previewPage(result));

for (const { level, code, message, line } of result.problems) {
  console.error(`${file}:${line ?? "?"}: ${level}: ${message} (${code})`);
}
console.log(out);
