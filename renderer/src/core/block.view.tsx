import type { ReactNode } from "react";
import { InlineView } from "./inline.view.tsx";
import type { Block, ListItem, TaskState } from "./model.domain.ts";
import type { RootAttributes } from "./placement.domain.ts";

export interface BlockViewProps {
  readonly block: Block;
  /** Attributes of every block and list item that has some. */
  readonly roots: ReadonlyMap<Block | ListItem, RootAttributes>;
  /** Words for a task's box, in the document's language. */
  readonly taskLabels: Readonly<Record<TaskState, string>>;
}

export function BlockView({ block, roots, taskLabels }: BlockViewProps): ReactNode {
  const root = roots.get(block);
  const inner = (blocks: readonly Block[]): ReactNode =>
    blocks.map((child, index) => (
      <BlockView key={index} block={child} roots={roots} taskLabels={taskLabels} />
    ));
  switch (block.kind) {
    case "paragraph":
      return <p {...root}><InlineView content={block.content} /></p>;
    case "heading": {
      const Heading = `h${block.depth}` as const;
      return <Heading {...root}><InlineView content={block.content} /></Heading>;
    }
    case "quote":
      return <blockquote {...root}>{inner(block.blocks)}</blockquote>;
    case "rule":
      return <hr {...root} />;
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={index} {...roots.get(item)} data-task={item.task ?? undefined}>
          {item.task !== null && (
            <input type="checkbox" disabled checked={item.task === "done"} aria-label={taskLabels[item.task]} />
          )}
          <InlineView content={item.content} />
          {inner(item.blocks)}
        </li>
      ));
      return block.start === null
        ? <ul {...root}>{items}</ul>
        : <ol {...root} start={block.start === 1 ? undefined : block.start}>{items}</ol>;
    }
  }
}
