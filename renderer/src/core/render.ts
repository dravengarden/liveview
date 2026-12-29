import type { BlockList } from "../contract/blocks.domain.ts";
import { blockView, type Labels } from "./block.view.ts";
import type { Catalog } from "./catalog.ts";
import type { ComponentData, ComponentResult } from "./components.ts";
import type { Block, ComponentBlock } from "./model.domain.ts";
import { prepareCode } from "./code.ts";
import { text } from "./html.ts";
import type { Formulas } from "./inline.view.ts";
import type { CodeLanguage } from "./language.ts";
import { parseMarkdown } from "./parse-markdown.ts";
import { type OutlineEntry, placeBlocks } from "./placement.domain.ts";
import type { Problem } from "./problem.domain.ts";
import type { Node, Root } from "./tree.domain.ts";
import type { Files, Resource } from "./units.ts";

export interface RenderOptions {
  /** Language of the document, as a BCP 47 tag such as `en` or `zh-CN`. */
  readonly lang: string;
  /** Distinguishes footnotes when the host mounts the same text more than once. */
  readonly namespace?: string;
  readonly sourceLines?: boolean;
  readonly codeLabels?: Readonly<Record<string, string>>;
  /**
   * File hashes or image metadata supplied by the host, by path from the document.
   * With it, an image whose file is not there is an error.
   */
  readonly files?: Files;
  readonly catalog?: Catalog;
  readonly defaults: Pick<Catalog, "containers" | "fences" | "alerts" | "disclosure" | "strict"> & { readonly load: (tree: readonly import("./model.domain.ts").SourceBlock[]) => Promise<Catalog> };
  readonly languages: readonly CodeLanguage[];
}

export interface RenderResult {
  /** The document's blocks. The host puts them in an element with the class `doc`. */
  readonly html: string;
  /** Text of the first level 1 heading, which is also in `html`. */
  readonly title: string | null;
  readonly outline: readonly OutlineEntry[];
  readonly blocks: BlockList;
  /** Every file that the page shows. The renderer reads none of them. */
  readonly resources: readonly Resource[];
  /** The lines between the fences of front matter, unread; null if there is none. */
  readonly frontMatter: string | null;
  /** In the order of the source. A document with an error is still a whole page, but must not be published. */
  readonly problems: readonly Problem[];
}

const LABELS = {
  en: { notes: "Footnotes", back: "Back to reference", open: "To do", done: "Done", table: "Table", drawing: "Drawing", math: "Formula",
    code: "Code", copy: "Copy", copied: "Copied", failed: "Copy failed" },
  zh: { notes: "脚注", back: "返回引用", open: "未完成", done: "已完成", table: "表格", drawing: "图", math: "公式",
    code: "代码", copy: "复制", copied: "已复制", failed: "复制失败" },
} satisfies Record<string, Labels>;

/** The page as a tree, for a host that builds it with something else than HTML text. */
export interface TreeResult extends Omit<RenderResult, "html"> {
  readonly tree: Root;
  readonly components?: Readonly<Record<string, ComponentData>>;
}

async function read(source: string, { files, catalog, defaults, lang, namespace }: RenderOptions) {
  const parsed = parseMarkdown(source, files, catalog ?? defaults, namespace, lang);
  if (!catalog && !parsed.hasRawBlocks) {
    const problems: Problem[] = [];
    // SAFETY: the parser records every raw block, even inside quotes, tables and lists.
    const blocks = parsed.blocks as readonly Block[];
    return { parsed, blocks, components: new Map<ComponentBlock, ComponentResult>(),
      problems, resources: parsed.resources, listings: parsed.listings, equations: parsed.equations };
  }
  const { prepareComponents } = await import("./components.ts");
  const result = await prepareComponents(parsed.blocks, catalog ?? await defaults.load(parsed.blocks), lang);
  const resources = new Map(parsed.resources.map(resource => [resource.path, resource]));
  for (const item of result.resources) if (!resources.has(item.path)) resources.set(item.path, item);
  return { ...result, parsed, resources: [...resources.values()] };
}

export async function renderTree(source: string, options: RenderOptions): Promise<TreeResult> {
  const { lang, languages } = options;
  const { parsed, blocks, components, problems, resources, listings, equations } = await read(source, options);
  const { report, frontMatter } = parsed;
  const { title, outline, list, roots } = placeBlocks(blocks, lang, components, options.sourceLines);
  const formulas: Formulas = equations.length ? (await import("./typeset.ts")).typeset(equations, report) : new Map();
  const styles = listings.length ? await prepareCode(listings, languages, report, options.codeLabels) : new Map();
  const labels = /^zh(?:-|$)/i.test(lang) ? LABELS.zh : LABELS.en;
  const tags = new Map<string, string>();
  const page = { roots, labels, formulas, styles, components, tags, problems };
  const children = blocks.flatMap((block, index): readonly Node[] => {
    const view = blockView(block, page);
    return index === 0 ? [view] : [text("\n"), view];
  });
  const data: Record<string, ComponentData> = {};
  for (const [block, { data: prepared }] of components) {
    const { name, version, props } = block;
    data[roots.get(block)!["data-block"]!] = { name, version, props, data: prepared };
  }
  return {
    tree: { type: "root", children }, title, outline, resources, frontMatter,
    blocks: tags.size ? { ...list, blocks: list.blocks.map(record =>
      record.kind === "component" ? { ...record, tag: tags.get(record.id)! } : record) } : list,
    ...(components.size ? { components: data } : {}),
    problems: problems.length
      ? [...parsed.problems(), ...problems].sort((a, b) => a.line - b.line || a.column - b.column)
      : parsed.problems(),
  };
}
