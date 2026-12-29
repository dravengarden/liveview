// Build once with the publisher. Every URL in a stylesheet must survive
// storage under a content hash with no directory of neighbouring files.
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { interResources, mathResources } from "liveview-renderer/fonts";

async function bundle(entry, target, defines = {}) {
  const result = await Bun.build({
    entrypoints: [entry], target, minify: true, define: { ...defines, "process.env.NODE_ENV": "\"production\"" },
  });
  if (!result.success || result.outputs.length !== 1) throw new Error(result.logs.join("\n") || entry);
  return result.outputs[0].text();
}

const engine = await bundle("web/worker/main.ts", "bun");
// Invalidate pages published before selection, when all bodies named the small client.
const fingerprint = new Bun.CryptoHasher("sha256").update("per-chapter-client-v1").update(engine).digest("hex");
const client = await bundle(fileURLToPath(import.meta.resolve("liveview-renderer/client")), "browser");
// Keep a single digest-checked client resource. Even on an interactive
// chapter the browser need not parse React or the charts until a view is near.
const viewer = await bundle("web/worker/legacy.tsx", "browser");
const legacy = await bundle("web/worker/client.ts", "browser", {
  VIEWER_GZIP: JSON.stringify(gzipSync(viewer, { level: 9 }).toString("base64")),
});
const css = await bundle("web/worker/document.css", "browser");
const file = path => Bun.file(new URL(import.meta.resolve(path)));
const fonts = new Map();
for (const path of mathResources.filter(path => path.endsWith(".woff2"))) {
  fonts.set(path, Buffer.from(await file(path).arrayBuffer()).toString("base64"));
}
const math = (await file(mathResources[0]).text()).replace(/src:url\((fonts\/[^)]+\.woff2)\)[^}]+/g, (_, path) =>
  `src:url(data:font/woff2;base64,${fonts.get("katex/dist/" + path)}) format("woff2")`);
const inter = Buffer.from(await file(interResources[1]).arrayBuffer()).toString("base64");
const style = css.replace(/url\([^)]*inter-latin-wght-normal\.woff2["']?\)/g, `url(data:font/woff2;base64,${inter})`);
if (/@import|url\(["']?(?!data:|["'])|base64,undefined/.test(style + math)) throw new Error("Unbundled font");
await Bun.write(process.argv[2], JSON.stringify({
  "client.js": client + '\nexport const rendererBuild = "' + fingerprint + '";\n',
  "interactive.js": legacy + '\nexport const rendererBuild = "' + fingerprint + '";\n',
  "style.css": style,
  "math.css": math,
}));
