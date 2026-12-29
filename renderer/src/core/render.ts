import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BlockList } from "../contract/blocks.domain.ts";
import { BlockView } from "./block.view.tsx";
import type { TaskState } from "./model.domain.ts";
import { parseMarkdown } from "./parse-markdown.ts";
import { type OutlineEntry, placeBlocks } from "./placement.domain.ts";
import type { Problem } from "./problem.domain.ts";

export interface RenderOptions {
  /** Language of the document, as a BCP 47 tag such as `en` or `zh-CN`. */
  readonly lang: string;
}

export interface RenderResult {
  /** The document's blocks. The host puts them in an element with the class `doc`. */
  readonly html: string;
  /** Text of the first level 1 heading, which is also in `html`. */
  readonly title: string | null;
  readonly outline: readonly OutlineEntry[];
  readonly blocks: BlockList;
  /** A document with an error is still a whole page, but must not be published. */
  readonly problems: readonly Problem[];
}

const TASK_LABELS = {
  en: { open: "To do", done: "Done" },
  zh: { open: "未完成", done: "已完成" },
} satisfies Record<string, Record<TaskState, string>>;

/** The same source and version give the same bytes. */
export async function render(source: string, { lang }: RenderOptions): Promise<RenderResult> {
  const { blocks, problems } = parseMarkdown(source);
  const { title, outline, list, roots } = placeBlocks(blocks, lang);
  const taskLabels = /^zh(?:-|$)/i.test(lang) ? TASK_LABELS.zh : TASK_LABELS.en;
  const html = blocks
    .map((block) => renderToStaticMarkup(createElement(BlockView, { block, roots, taskLabels })))
    .join("\n");
  return { html, title, outline, blocks: list, problems };
}
