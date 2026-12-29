import { syntax } from "./catalog/syntax.ts";
import { toHtml } from "./core/html.ts";
import { type RenderOptions as Options, type RenderResult, renderTree as build, type TreeResult } from "./core/render.ts";
import { languages } from "./languages/defaults.ts";

const defaults: Options["defaults"] = {
  ...syntax,
  load: async tree => (await import("./catalog/defaults.ts")).forPage(tree),
};

export type RenderOptions = Omit<Options, "languages" | "defaults"> & Partial<Pick<Options, "languages">> & { readonly compact?: boolean };

export function renderTree(source: string, options: RenderOptions): Promise<TreeResult> {
  return build(source, { languages, defaults, ...options });
}

/** The same source and version give the same bytes. */
export async function render(source: string, options: RenderOptions): Promise<RenderResult> {
  const { tree, components: _components, ...rest } = await renderTree(source, options);
  return { html: toHtml(tree, options.compact), ...rest };
}
