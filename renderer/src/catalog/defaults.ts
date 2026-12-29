import type { Catalog } from "../core/catalog.ts";
import type { SourceBlock } from "../core/model.domain.ts";
import type { Registration } from "./definition.ts";
import { loaders } from "./load.gen.ts";
import { createCatalog, rawBlocks } from "./read.ts";
import { syntax } from "./syntax.ts";

const available: Readonly<Record<string, () => Promise<Registration>>> = loaders;

export async function forPage(tree: readonly SourceBlock[]): Promise<Catalog> {
  const names = new Set(rawBlocks(tree).map(raw => raw.name));
  const used = [...names].filter(name => Object.hasOwn(available, name));
  return createCatalog(syntax, await Promise.all(used.map(name => available[name]!())));
}
