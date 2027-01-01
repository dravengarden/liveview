import { cp, rm } from "node:fs/promises";
import config from "./wrangler.json";
import { rules } from "./rules.ts";
const dist = "../web/dist";
const files = Array.from(new Bun.Glob("**/*").scanSync({ cwd: dist, onlyFiles: true })).sort();
const shell = ["/", "/404.html", ...files.filter((f) => !f.startsWith("app-bundle/")).map((f) => "/" + f)];
const bundle = files.filter((f) => f.startsWith("app-bundle/")).map((f) => f.slice(11));
const ota = await Bun.file(dist + "/app-bundle/manifest-files.json").json();
const version = async (path: string) =>
  (await Bun.file(dist + path).text()).match(/(?:assets\/)?index-[\w.-]+?\.js/)![0];
const queries = Object.fromEntries(
  (await Bun.file("../src/store/sql/queries.sql").text())
    .split(/^-- name: /m)
    .slice(1)
    .map((section) => [section.split(/\s/)[0], section.slice(section.indexOf("\n")).split(";")[0]!.trim()]),
);
// Keep C1's conditional statements byte-for-byte. Fail the build if Rust changes their shape.
const rust = (await Bun.file("../src/auth/sqlite.rs").text()).split("#[cfg(test)]")[0]!;
const auth: Record<string, string> = {};
for (const part of rust.split(/async fn /).slice(1)) {
  const match = part.match(/sqlx::query(?:_scalar::<_, String>)?\(\s*"([^"]+)"/);
  if (match) auth[part.split("(")[0]!] = match[1]!;
}
for (const name of [
  "begin",
  "remember",
  "bind_request",
  "take",
  "repeated",
  "open_session",
  "offer",
  "redeem",
  "session",
  "touch",
  "revoke",
])
  if (!auth[name]) throw Error("missing auth SQL " + name);
const index = await Bun.file(dist + "/index.html").text();
const hashes = Array.from(
  index.matchAll(/<script>([\s\S]*?)<\/script>/g),
  (m) => "'sha256-" + new Bun.CryptoHasher("sha256").update(m[1]!).digest("base64") + "'",
);
const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' " +
  hashes.join(" ") +
  "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' wss:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const constants = {
  CSP,
  QUERIES: queries,
  AUTH_SQL: auth,
  SHELL: shell,
  BUNDLE: bundle,
  OTA: ota,
  VERSION: await version("/index.html"),
  APP_VERSION: await version("/app-bundle/index.html"),
  TEST: process.argv.includes("--test"),
};
await rm(".local/assets", { recursive: true, force: true });
await cp(dist, ".local/assets", { recursive: true });
const rootFiles = shell.filter((file) => !file.startsWith("/assets/") && !file.startsWith("/katex/"));
const exclusions = ["!/assets/*", "!/katex/*", ...rootFiles.map((p) => "!" + p)].sort();
if (
  JSON.stringify(exclusions) !==
  JSON.stringify(config.assets.run_worker_first.filter((p) => p.startsWith("!")).sort())
)
  throw Error("asset exclusions differ from public files");
await Bun.write(
  ".local/assets/_headers",
  [
    "/*",
    "  Content-Security-Policy: " + CSP,
    "  X-Content-Type-Options: nosniff",
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "/katex/*",
    "  Cache-Control: no-cache",
    ...rootFiles.flatMap((file) => [file, "  Cache-Control: no-cache"]),
  ].join("\n") + "\n",
);
await Bun.write(".local/assets/_redirects", "/ /index.html 200\n");
await Bun.write(".local/assets/404.html", "<!doctype html><title>Not found</title>Not found");
await rules(shell, "h".repeat(40), ["A".repeat(16), "B".repeat(16)]);
await Bun.write(".local/edge.txt", await rules(shell));
const built = await Bun.build({
  entrypoints: ["src/worker.ts"],
  target: "browser",
  outdir: ".local",
  external: ["cloudflare:workers"],
  define: Object.fromEntries(Object.entries(constants).map(([k, v]) => [k, JSON.stringify(v)])),
});
if (!built.success) throw new AggregateError(built.logs);
