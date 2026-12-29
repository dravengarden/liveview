// Build the release locally. No registry publication or repository operations.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = (name: string) => readFileSync(join(root, name), "utf8");
interface Manifest {
  name: string;
  version: string;
  license: string;
  description: string;
  exports: Record<string, string>;
  dependencies: Record<string, string>;
}
const manifest: Manifest = JSON.parse(source("package.json"));
const { name, version, license, description, exports: entries, dependencies } = manifest;
const filename = name + "-" + version + ".tgz";
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** Resolve the installed production graph, including nested versions. */
function notices() {
  const found = new Map<string, string>();
  function collect(parent: string, names: string[]) {
    for (const dependency of names) {
      let dir = parent;
      while (!existsSync(join(dir, "node_modules", dependency, "package.json"))) {
        if (dirname(dir) === dir) throw new Error("Missing dependency " + dependency);
        dir = dirname(dir);
      }
      const folder = join(dir, "node_modules", dependency);
      const pkg: Manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
      const key = pkg.name + "@" + pkg.version;
      if (found.has(key)) continue;
      assert.ok(["MIT", "ISC", "BSD-2-Clause"].includes(pkg.license), key + " has an unchecked licence");
      const file = readdirSync(folder).find(f => /^licen[cs]e(\.(md|txt))?$/i.test(f));
      assert.ok(file, key + " needs a notice");
      found.set(key, readFileSync(join(folder, file), "utf8").trim());
      collect(folder, Object.keys(pkg.dependencies ?? {}));
    }
  }
  collect(root, Object.keys(dependencies));
  const groups = new Map<string, string[]>();
  for (const key of [...found.keys()].sort()) {
    const text = found.get(key)!;
    groups.set(text, [...groups.get(text) ?? [], key]);
  }
  return source("THIRD-PARTY-NOTICES").trimEnd() + "\n\nInstalled dependencies\n\n" +
    [...groups].map(([text, packages]) => packages.join("\n") + "\n\n" + text).join("\n\n") + "\n";
}

function files(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const path = dir + "/" + entry.name;
    if (entry.isDirectory()) return files(path);
    assert.ok(entry.isFile(), path);
    if (path.endsWith(".test.ts")) return [];
    assert.ok(dir.startsWith("src") ? /\.(ts|css|woff2)$/.test(path) : /\.(md|blocks\.json|svg|css)$/.test(path), path);
    return [path];
  });
}

function build(folder: string) {
  const target = join(folder, "package");
  const content = new Map<string, Buffer>();
  for (const file of [...files("src"), ...files("fixtures"), "README.md", "AUTHORING.md", "CHANGELOG.md", "catalog.json"]) {
    const data = readFileSync(join(root, file));
    if (!file.endsWith(".woff2")) {
      const text = data.toString();
      assert.doesNotMatch(text, /(?:\/(?:home|Users|private|tmp)\/|[A-Z]:\\Users\\|\b(?:localhost|127\.0\.0\.1)\b)/i, file);
      if (file.startsWith("fixtures/")) {
        const body = text.replaceAll('xmlns="http://www.w3.org/2000/svg"', "");
        assert.doesNotMatch(body, /[\w.+-]+@[\w.-]+\.\w+|(?:https?:)?\/\/(?!example\.com(?:[/?#\s]|$))|\bfile:/i, file);
      }
    }
    content.set(file, data);
  }
  assert.ok(source("CHANGELOG.md").split("\n").includes("## " + version));
  content.set("package.json", Buffer.from(JSON.stringify({ name, version, description, license, type: "module", exports: entries, dependencies }, null, 2) + "\n"));
  content.set("LICENSE", Buffer.from(source("../LICENSE")));
  content.set("THIRD-PARTY-NOTICES", Buffer.from(notices()));
  const list = [...content.keys()].sort();
  for (const file of list) {
    mkdirSync(dirname(join(target, file)), { recursive: true });
    writeFileSync(join(target, file), content.get(file)!);
  }
  const tar = execFileSync("tar", ["--format=ustar", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner",
    "--mode=0644", "-cf", "-", ...list.map(file => "package/" + file)], { cwd: folder, maxBuffer: 8 << 20 });
  const bytes = gzipSync(tar, { level: 9 });
  const inventory = list.map(file => content.get(file)!.length + "\tpackage/" + file + "\n").join("");
  return { bytes, inventory, count: list.length };
}

function smoke(dir: string, archive: Buffer) {
  mkdirSync(dir);
  writeFileSync(join(dir, filename), archive);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ private: true, dependencies: { [name]: "file:./" + filename } }));
  execFileSync(process.execPath, ["install", "--ignore-scripts", "--no-progress"], { cwd: dir });
  const script = `
    import { render } from "liveview-renderer";
    import { stylesFor } from "liveview-renderer/styles";
    import { readFileSync } from "node:fs";
    import assert from "node:assert/strict";
    const root = "node_modules/liveview-renderer/fixtures/";
    const load = path => readFileSync(root + path, "utf8");
    for (const file of JSON.parse(process.argv[2])) {
      const page = await render(load(file), {lang: file.split(".").at(-2), files: {"leaf.svg": "hash-of-leaf"}});
      assert.deepEqual(page.problems, []);
      assert.ok(page.html.length > 0);
      for (const sheet of stylesFor(page.html)) assert.ok(readFileSync(new URL(import.meta.resolve(sheet))).length);
      assert.deepEqual(page.blocks, JSON.parse(load(file.replace(/.md$/, ".blocks.json"))));
    }
  `;
  writeFileSync(join(dir, "smoke.ts"), script);
  const articles = readdirSync(join(root, "fixtures")).filter(file => file.endsWith(".md"));
  execFileSync(process.execPath, ["run", "smoke.ts", JSON.stringify(articles)], { cwd: dir });
  console.log("Clean install matched " + articles.length + " golden block lists");
}

const temp = mkdtempSync(join(tmpdir(), "renderer-pack-"));
try {
  const first = build(join(temp, "one"));
  const second = build(join(temp, "two"));
  assert.ok(first.bytes.equals(second.bytes), "The two builds differ");
  smoke(join(temp, "consumer"), first.bytes);
  const inventory = filename + ".files.tsv";
  const checksums = digest(first.bytes) + "  " + filename + "\n" + digest(first.inventory) + "  " + inventory + "\n";
  if (!process.argv.includes("--check")) {
    const out = resolve(root, "dist");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, filename), first.bytes);
    writeFileSync(join(out, inventory), first.inventory);
    writeFileSync(join(out, "SHA256SUMS"), checksums);
  }
  console.log(first.count + " files, " + first.bytes.length + " bytes\n" + checksums);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
