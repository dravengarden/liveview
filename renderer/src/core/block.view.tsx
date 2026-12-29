import type { ReactNode } from "react";
import { ImageView, InlineView } from "./inline.view.tsx";
import type { Block, ListItem, TableRow, TaskState } from "./model.domain.ts";
import type { RootAttributes } from "./placement.domain.ts";

/** Words for what the page shows without words, in the document's language. */
export type Labels = Readonly<Record<TaskState | "table" | "drawing", string>>;

export interface BlockViewProps {
  readonly block: Block;
  /** Attributes of every block and list item that has some. */
  readonly roots: ReadonlyMap<Block | ListItem, RootAttributes>;
  readonly labels: Labels;
}

export function BlockView({ block, roots, labels }: BlockViewProps): ReactNode {
  const root = roots.get(block);
  const inner = (blocks: readonly Block[]): ReactNode =>
    blocks.map((child, index) => (
      <BlockView key={index} block={child} roots={roots} labels={labels} />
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
    case "image":
      return <p {...root}><ImageView image={block.image} /></p>;
    case "drawing":
      return (
        <div
          {...root}
          data-drawing=""
          data-scroll=""
          tabIndex={0}
          role="group"
          aria-label={block.label ?? labels.drawing}
          dangerouslySetInnerHTML={{ __html: block.svg }}
        />
      );
    case "container": {
      const Container = block.tag;
      return (
        <Container {...root} data-align={block.align} open={block.tag === "details" ? block.open : undefined}>
          <InlineView content={block.content} />
          {inner(block.blocks)}
        </Container>
      );
    }
    case "table": {
      const row = (cells: TableRow, index: number): ReactNode => (
        <tr key={index}>
          {cells.map(({ header, align, columns, rows, content, blocks }, column) => {
            const Cell = header ? "th" : "td";
            return (
              <Cell
                key={column}
                data-align={align ?? undefined}
                colSpan={columns === 1 ? undefined : columns}
                rowSpan={rows === 1 ? undefined : rows}
              >
                <InlineView content={content} />
                {inner(blocks)}
              </Cell>
            );
          })}
        </tr>
      );
      // Only this box scrolls sideways, and the keyboard can reach it.
      return (
        <div {...root} data-table="" data-scroll="" tabIndex={0} role="group" aria-label={labels.table}>
          <table>
            {block.head.length > 0 && <thead>{block.head.map(row)}</thead>}
            {block.rows.length > 0 && <tbody>{block.rows.map(row)}</tbody>}
          </table>
        </div>
      );
    }
    case "list": {
      const items = block.items.map((item, index) => (
        <li key={index} {...roots.get(item)} data-task={item.task ?? undefined}>
          {item.task !== null && (
            <input type="checkbox" disabled checked={item.task === "done"} aria-label={labels[item.task]} />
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
