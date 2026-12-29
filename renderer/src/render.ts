import { toHtml } from "./core/html.ts";
import { type RenderOptions as Options, type RenderResult, renderTree as build, type TreeResult } from "./core/render.ts";
import { languages } from "./languages/defaults.ts";

export type RenderOptions = Omit<Options, "languages"> & Partial<Pick<Options, "languages">>;

export function renderTree(source: string, options: RenderOptions): Promise<TreeResult> {
  return build(source, { languages, ...options });
}

/** The same source and version give the same bytes. */
export async function render(source: string, options: RenderOptions): Promise<RenderResult> {
  const { tree, ...rest } = await renderTree(source, options);
  return { html: toHtml(tree), ...rest };
}
