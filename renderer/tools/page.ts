// just renderer-page <file> [--lang <tag>] [--out <file>] [--base-only] [--css <file>]
// Renders a Markdown file to one HTML page, by default in the user's cache folder:
// the temporary folder of a development shell goes with the shell.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { render } from "../src/render.ts";
import { previewPage } from "./preview-page.ts";

const { values, positionals: [file] } = parseArgs({
  allowPositionals: true,
  options: { lang: { type: "string" }, out: { type: "string" }, "base-only": { type: "boolean" }, css: { type: "string" } },
});
if (file === undefined) {
  console.error("usage: just renderer-page <file> [--lang <tag>] [--out <file>] [--base-only] [--css <file>]");
  process.exit(2);
}
// `book/zh/chapter.md` and `article.zh.md` name their language.
const lang = values.lang ?? /[/.](en|zh)(?:\.md$|\/[^/]*$)/.exec(resolve(file))?.[1] ?? "en";
const source = await readFile(file, "utf8");
// The first pass says which files the document needs, the second gets their hashes.
const first = await render(source, { lang });
const { resources } = first;
const files: Record<string, string | import("../src/core/units.ts").ImageFile> = {};
const images = new Map<string, string>();
for (const { path } of resources) {
  const bytes = await readFile(join(dirname(resolve(file)), path)).catch(() => null);
  if (bytes === null) continue;
  const hash = createHash("sha256").update(bytes).digest("hex");
  // The preview host knows PNG dimensions from the fixed-size IHDR.
  files[path] = bytes.length >= 24 && bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
    ? { hash, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : hash;
  const type = extname(path).slice(1).toLowerCase().replace(/^svg$/, "svg+xml").replace(/^jpg$/, "jpeg");
  images.set(encodeURI(path), `data:image/${type};base64,${bytes.toString("base64")}`);
}
const result = resources.length ? await render(source, { lang, files }) : first;
const out = resolve(
  values.out ?? join(
    process.env["XDG_CACHE_HOME"] || join(homedir(), ".cache"),
    "liveview-renderer",
    `${basename(file).replace(/\.md$/, "")}.${lang}.html`,
  ),
);
await mkdir(dirname(out), { recursive: true });
const hostCss = values.css === undefined ? "" : await readFile(values.css, "utf8");
await writeFile(out, await previewPage(result, { images, baseOnly: values["base-only"] ?? false, hostCss }));

for (const { level, code, message, line, column } of result.problems) {
  console.error(`${file}:${line}:${column}: ${level}: ${message} (${code})`);
}
console.log(out);
