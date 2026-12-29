import { registrations } from "./registry.gen.ts";
import { createCatalog } from "./read.ts";
import { syntax } from "./syntax.ts";

export const catalog = createCatalog(syntax, registrations);
export { createCatalog } from "./read.ts";
export type { Registration } from "./definition.ts";
export type { CatalogEntry, JsonSchema } from "./contract.domain.ts";
export type { Catalog } from "../core/catalog.ts";
