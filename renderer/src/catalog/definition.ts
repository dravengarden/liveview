import type { ComponentDefinition, Json } from "../contract/component.domain.ts";
import type { CatalogEntry } from "./contract.domain.ts";
import type { Block } from "../core/model.domain.ts";

export interface Registration {
  /** Partition direct children in document order. The props copy includes checked state and can receive layout flags. */
  readonly layout?: (body: readonly Block[], props: Record<string, unknown>) => Record<string, readonly Block[]>;
  readonly entry: CatalogEntry;
  readonly definition: ComponentDefinition;
}

export function field(props: Json, key: string): Json | undefined {
  return props && typeof props === "object" && key in props && !Array.isArray(props)
    ? (props as Readonly<Record<string, Json>>)[key] : undefined;
}

export function titled(entry: CatalogEntry, view: ComponentDefinition["view"]): Registration {
  return { entry, definition: {
    live: entry.live, view, labels: {},
    describe: ({ props }) => ({ text: String(field(props, "title") ?? ""), targets: [], problems: [] }),
  } };
}
