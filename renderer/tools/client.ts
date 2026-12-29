import catalog from "../catalog.json" with { type: "json" };
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/** The preview and browser tests run the reader build, offline. */
export async function clientScript(html?: string): Promise<string> {
  const entry = fileURLToPath(new URL("../src/client/entry.ts", import.meta.url));
  const skip = Object.values(catalog.components).filter(entry => entry.live && html !== undefined &&
    !new RegExp(' data-component="?' + entry.name + "@" + entry.version + '[" >]').test(html));
  const flags = skip.flatMap(entry => ["--define", "DOC_SKIP_" + entry.name.replaceAll("-", "_") + "=true"]);
  const { stdout } = await promisify(execFile)(process.execPath, ["build", entry, "--minify", "--format=esm", ...flags]);
  return `import { enhance } from "data:text/javascript;base64,${Buffer.from(stdout).toString("base64")}";`;
}
