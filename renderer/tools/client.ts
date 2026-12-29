import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/** The preview and browser tests run the reader build, offline. */
export async function clientScript(): Promise<string> {
  const entry = fileURLToPath(new URL("../src/client/entry.ts", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, ["build", entry, "--minify", "--format=esm"]);
  return `import { enhance } from "data:text/javascript;base64,${Buffer.from(stdout).toString("base64")}";`;
}
