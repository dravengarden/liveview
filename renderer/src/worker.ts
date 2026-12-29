import { CONTRACT } from "./contract/blocks.domain.ts";
import type { Catalog } from "./core/catalog.ts";
import type { Files } from "./core/units.ts";
import { render } from "./render.ts";

interface Request {
  readonly lang: string;
  readonly source: string;
  readonly files?: Files;
}

function valid(value: unknown): value is Request {
  if (!value || typeof value !== "object" ||
    !("lang" in value) || typeof value.lang !== "string" ||
    !("source" in value) || typeof value.source !== "string") return false;
  if (!("files" in value)) return true;
  const files = value.files;
  return files !== null && typeof files === "object" && !Array.isArray(files) &&
    Object.values(files).every(hash => typeof hash === "string");
}

/** One reply per input line, in order. Only the host may supply a catalog. */
export async function* worker(
  lines: AsyncIterable<string>, version: string, catalog?: Catalog,
): AsyncGenerator<string> {
  yield JSON.stringify({ version, contract: CONTRACT });
  for await (const line of lines) {
    try {
      const request: unknown = JSON.parse(line);
      if (!valid(request)) throw new Error("Invalid render request");
      const { lang, files, source } = request;
      yield JSON.stringify(await render(source, { lang, ...(files && { files }), ...(catalog && { catalog }) }));
    } catch (error) {
      yield JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
    }
  }
}
