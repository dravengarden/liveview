import type { ComponentDefinition } from "../contract/component.domain.ts";
import type { ComponentBlock } from "../core/model.domain.ts";
import type { TreeResult } from "../core/render.ts";
import { renderTree } from "../render.ts";

/** Exercise a definition with the same preparation, placement and validation as a page. */
export function renderComponent(
  definition: ComponentDefinition, block: ComponentBlock, lang: string,
): Promise<TreeResult> {
  return renderTree("", {
    lang,
    catalog: {
      containers: {}, fences: [],
      async read() { return { blocks: [block], problems: [] }; },
      get: (name, version) => name === block.name && version === block.version ? definition : undefined,
    },
  });
}
