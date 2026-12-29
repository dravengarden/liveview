import { toHtml } from "./core/html.ts";
import { type RenderOptions as Options, type RenderResult, renderTree as build, type TreeResult } from "./core/render.ts";
import { languages } from "./languages/defaults.ts";

export type RenderOptions = Omit<Options, "languages" | "unsupportedFences"> & Partial<Pick<Options, "languages">>;

export function renderTree(source: string, options: RenderOptions): Promise<TreeResult> {
  return build(source, { languages, unsupportedFences: ["mermaid"], ...options });
}

/** The same source and version give the same bytes. */
export async function render(source: string, options: RenderOptions): Promise<RenderResult> {
  const { tree, components: _components, ...rest } = await renderTree(source, options);
  return { html: toHtml(tree), ...rest };
}
