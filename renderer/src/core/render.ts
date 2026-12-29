import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BlockList } from "../contract/blocks.domain.ts";
import { BlockView, type Labels } from "./block.view.tsx";
import { parseMarkdown } from "./parse-markdown.ts";
import { type OutlineEntry, placeBlocks } from "./placement.domain.ts";
import type { Problem } from "./problem.domain.ts";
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
  en: { open: "To do", done: "Done", table: "Table", drawing: "Drawing" },
  zh: { open: "未完成", done: "已完成", table: "表格", drawing: "图" },
} satisfies Record<string, Labels>;

/** The same source and version give the same bytes. */
export async function render(source: string, { lang, files }: RenderOptions): Promise<RenderResult> {
  const { blocks, problems, resources, frontMatter } = parseMarkdown(source, files);
  const { title, outline, list, roots } = placeBlocks(blocks, lang);
  const labels = /^zh(?:-|$)/i.test(lang) ? LABELS.zh : LABELS.en;
  const html = blocks
    .map((block) => renderToStaticMarkup(createElement(BlockView, { block, roots, labels })))
    .join("\n");
  return { html, title, outline, blocks: list, resources, frontMatter, problems };
}
