import { catalog, type Catalog } from "liveview-renderer/components";
import type { Problem, RawBlock, SourceBlock, TableCell } from "liveview-renderer";

import { adapt, definition } from "./interactive.ts";

const name = "interactive-view";

export const liveCatalog: Catalog = {
  ...catalog,
  fences: [...catalog.fences, name],
  get(key, version) {
    return key === name && version === 1 ? definition : catalog.get(key, version);
  },
  async read(tree, lang) {
    const problems: Problem[] = [];
    const list = (nodes: readonly SourceBlock[]) => Promise.all(nodes.map(visit));
    const cell = async (c: TableCell<RawBlock>) => ({ ...c, blocks: await list(c.blocks) });
    const row = (cells: readonly TableCell<RawBlock>[]) => Promise.all(cells.map(cell));
    async function visit(node: SourceBlock): Promise<SourceBlock> {
      if (node.kind === "raw") {
        if (typeof node.body !== "string") return { ...node, body: await list(node.body) };
        if (node.name !== name) return node;
        const { line } = node;
        try {
          const view = await adapt(node.body, line, lang);
          if (view) return view;
        } catch {
          // An invalid v1 payload must never reject the enclosing publication.
        }
        const message = /^zh/.test(lang) ? "第 " + line + " 行的交互视图无法显示。" : "Cannot display interactive view at line " + line + ".";
        problems.push({ line, column: 1, code: "interactive-view", message, level: "information" });
        return { kind: "paragraph", line, content: [{ kind: "text", text: message }] };
      }
      if ("blocks" in node) return { ...node, blocks: await list(node.blocks) };
      if (node.kind === "list") return { ...node, items: await Promise.all(node.items.map(async i => ({ ...i, blocks: await list(i.blocks) }))) };
      if (node.kind === "table") return { ...node, head: await Promise.all(node.head.map(row)), rows: await Promise.all(node.rows.map(row)) };
      return node;
    }
    const result = await catalog.read(await list(tree), lang);
    return { blocks: result.blocks, problems: [...result.problems, ...problems] };
  },
};
