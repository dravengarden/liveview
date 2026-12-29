import type { Problem } from "../contract/component.domain.ts";
import type { ComponentResult } from "./components.ts";
import { componentView } from "./component.view.ts";
import type { ListingStyle } from "./code.ts";
import { listingView } from "./listing.view.ts";
import { element } from "./html.ts";
import { type Formulas, imageView, inlineView } from "./inline.view.ts";
import type { Block, ComponentBlock, Listing, ListItem, TableRow, TaskState } from "./model.domain.ts";
import type { RootAttributes } from "./placement.domain.ts";
import type { Child, Element } from "./tree.domain.ts";

/** Words for what the page shows without words, in the document's language. */
export type Labels = Readonly<Record<TaskState | "table" | "drawing" | "math" | "code" | "copy" | "copied" | "failed" | "notes" | "back", string>>;

export interface PageContext {
  /** Attributes of every block and list item that has some. */
  readonly roots: ReadonlyMap<Block | ListItem, RootAttributes>;
  readonly styles: ReadonlyMap<Listing, ListingStyle>;
  readonly formulas: Formulas;
  readonly labels: Labels;
  readonly components: ReadonlyMap<ComponentBlock, ComponentResult>;
  readonly tags: Map<string, string>;
  readonly problems: Problem[];
}

export function blockView(block: Block, page: PageContext): Element {
  const root = page.roots.get(block);
  const inner = (blocks: readonly Block[]): Child => blocks.map((child) => blockView(child, page));
  switch (block.kind) {
    case "component": {
      const view = componentView(block, page.components.get(block)!, root!, inner, page.problems);
      page.tags.set(root!["data-block"]!, view.tagName);
      return view;
    }
    case "listing":
      return listingView(block, root, page.styles.get(block)!, page.labels);
    case "math":
      return element("div", { ...root, ...scrolls(page.labels.math) }, page.formulas.get(block)!);
    case "paragraph":
      return element("p", { ...root }, inlineView(block.content, page.formulas));
    case "heading":
      return element(`h${block.depth}`, { ...root }, inlineView(block.content, page.formulas));
    case "quote":
      return element("blockquote", { ...root }, inner(block.blocks));
    case "rule":
      return element("hr", { ...root });
    case "image":
      return element("p", { ...root }, imageView(block.image));
    case "drawing":
      return element("div", { ...root, "data-drawing": "", ...scrolls(block.label ?? page.labels.drawing) }, block.svg);
    case "container":
      return element(
        block.tag,
        { ...root, "data-align": block.align, open: block.open },
        inlineView(block.content, page.formulas),
        inner(block.blocks),
      );
    case "table": {
      const row = (cells: TableRow): Child =>
        element("tr", {}, cells.map(({ header, align, columns, rows, content, blocks }) =>
          element(
            header ? "th" : "td",
            {
              "data-align": align ?? undefined,
              colspan: columns === 1 ? undefined : columns,
              rowspan: rows === 1 ? undefined : rows,
            },
            inlineView(content, page.formulas),
            inner(blocks),
          )
        ));
      return element(
        "div",
        { ...root, "data-table": "", ...scrolls(page.labels.table) },
        element(
          "table",
          {},
          block.head.length > 0 ? element("thead", {}, block.head.map(row)) : [],
          block.rows.length > 0 ? element("tbody", {}, block.rows.map(row)) : [],
        ),
      );
    }
    case "list": {
      const list = element(
        block.start === null ? "ul" : "ol",
        { ...root, start: block.start === null || block.start === 1 ? undefined : block.start },
        block.items.map((item) =>
          element(
            "li",
            { ...page.roots.get(item), ...(item.note ? { id: item.note.id } : {}), "data-task": item.task ?? undefined },
            item.task === null ? [] : element("input", {
              type: "checkbox",
              disabled: true,
              checked: item.task === "done",
              "aria-label": page.labels[item.task],
            }),
            inlineView(item.content, page.formulas),
            inner(item.blocks),
            item.note?.calls.map((id, i) => element("a", {
              href: "#" + id, role: "doc-backlink", "data-chrome": "",
              "aria-label": page.labels.back + " " + item.note!.number + "." + (i + 1),
            }, i ? " ↩" + (i + 1) : "↩")) ?? [],
          )
        ),
      );
      return block.notes ? element("section", { role: "doc-endnotes", "aria-label": page.labels.notes }, list) : list;
    }
  }
}

/** Only this box scrolls sideways, and the keyboard can reach it. */
const scrolls = (label: string) => ({ "data-scroll": "", tabindex: 0, role: "group", "aria-label": label });
