import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";
import { worker } from "liveview-renderer/worker";
import { version } from "../../renderer/package.json" with { type: "json" };

// Keep the default catalog lazy. The host supplies any future adapters here.
const input = createInterface({ input: stdin, crlfDelay: Infinity });
for await (const line of worker(input, version)) {
  await new Promise<void>((resolve, reject) => {
    stdout.write(line + "\n", error => error ? reject(error) : resolve());
  });
}
