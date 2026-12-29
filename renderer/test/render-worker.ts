// Renders the documents it is given, starting at one of them, and sends the pages back in their order.

import { parentPort, workerData } from "node:worker_threads";
import { render } from "../src/entry.ts";

const { documents, first } = workerData as { readonly documents: readonly string[]; readonly first: number };
const pages: string[] = Array.from(documents, () => "");
for (let step = 0; step < documents.length; step += 1) {
  const index = (first + step) % documents.length;
  pages[index] = JSON.stringify(await render(documents[index] ?? "", { lang: "en" }));
}
parentPort?.postMessage(pages);
