import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";
import { worker } from "liveview-renderer/worker";
import { version } from "../../renderer/package.json" with { type: "json" };

async function* request(line?: string) {
  if (line !== undefined) yield line;
}

async function send(line: string) {
  await new Promise<void>((resolve, reject) => {
    stdout.write(line + "\n", error => error ? reject(error) : resolve());
  });
}

// Keep the renderer's default lazy catalog for ordinary chapters. The worker
// validates the request and decides which Markdown fences actually occur.
for await (const hello of worker(request(), version)) await send(hello);
const input = createInterface({ input: stdin, crlfDelay: Infinity });
for await (const line of input) {
  const extra = line.includes("interactive-view") ? (await import("./catalog.ts")).liveCatalog : undefined;
  const replies = worker(request(line), version, extra);
  await replies.next(); // The connection already has its protocol header.
  for await (const reply of replies) await send(reply);
}
