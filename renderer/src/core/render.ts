import type { BlockList } from "../contract/blocks.domain.ts";
import { blockView, type Labels } from "./block.view.ts";
import { text, toHtml } from "./html.ts";
import type { Formulas } from "./inline.view.ts";
import { parseMarkdown } from "./parse-markdown.ts";
import { type OutlineEntry, placeBlocks } from "./placement.domain.ts";
import type { Problem } from "./problem.domain.ts";
import type { Node, Root } from "./tree.domain.ts";
import type { Files, Resource } from "./units.ts";

export interface RenderOptions {
  /** Language of the document, as a BCP 47 tag such as `en` or `zh-CN`. */
  readonly lang: string;
  /**
   * Content hashes of the files that the host has, by path from the document.
   * With it, an image whose file is not there is an error.
   */
  readonly files?: Files;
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
  en: { open: "To do", done: "Done", table: "Table", drawing: "Drawing", math: "Formula" },
  zh: { open: "未完成", done: "已完成", table: "表格", drawing: "图", math: "公式" },
} satisfies Record<string, Labels>;

/** The page as a tree, for a host that builds it with something else than HTML text. */
export interface TreeResult extends Omit<RenderResult, "html"> {
  readonly tree: Root;
}

/** The same source and version give the same bytes. */
export async function render(source: string, options: RenderOptions): Promise<RenderResult> {
  const { tree, ...rest } = await renderTree(source, options);
  return { html: toHtml(tree), ...rest };
}

export async function renderTree(source: string, { lang, files }: RenderOptions): Promise<TreeResult> {
  const { blocks, equations, report, problems, resources, frontMatter } = parseMarkdown(source, files);
  const { title, outline, list, roots } = placeBlocks(blocks, lang);
  const formulas: Formulas = equations.length ? (await import("./typeset.ts")).typeset(equations, report) : new Map();
  const labels = /^zh(?:-|$)/i.test(lang) ? LABELS.zh : LABELS.en;
  const children = blocks.flatMap((block, index): readonly Node[] => {
    const view = blockView(block, { roots, labels, formulas });
    return index === 0 ? [view] : [text("\n"), view];
  });
  return { tree: { type: "root", children }, title, outline, blocks: list, resources, frontMatter, problems: problems() };
}
