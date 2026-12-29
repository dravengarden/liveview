// A host-defined component using only the public API.
import { type Catalog, type ComponentDefinition, element, readBlocks } from "../src/entry.ts";

export const note: ComponentDefinition = {
  live: false,
  labels: {},
  describe: ({ props }) => ({ text: String(props), targets: [], problems: [] }),
  view: ({ root, props, slot }) =>
    element("aside", root, element("strong", {}, String(props)), slot("body")),
};

export const catalog: Catalog = {
  containers: { note: [] },
  fences: [],
  async read(tree) {
    const blocks = readBlocks(tree, {
      block: ({ name, line, head }, body) => ({
        kind: "component", name, version: 1, line, props: head, slots: { body },
      }),
    });
    return { blocks, problems: [] };
  },
  get: (name, version) => name === "note" && version === 1 ? note : undefined,
};
