import type { ComponentDefinition, Problem } from "../contract/component.domain.ts";
import { diagram } from "../components/diagram/diagram.ts";
import { type Catalog, readBlocks } from "../core/catalog.ts";
import { syntax } from "./syntax.ts";

// The standalone definition counts from the first line of its source.
// A fenced component counts from the opening fence, one line earlier.
const inFence = (problem: Problem): Problem => ({ ...problem, line: problem.line + 1 });
const fencedDiagram: ComponentDefinition = {
  ...diagram,
  async describe(input) {
    const result = await diagram.describe(input);
    return { ...result, problems: result.problems.map(inFence) };
  },
  async prepare(input) {
    const result = await diagram.prepare(input);
    return { ...result, problems: result.problems.map(inFence) };
  },
};

export const catalog: Catalog = {
  ...syntax,
  async read(tree) {
    const blocks = readBlocks(tree, {
      block({ name, line, body }) {
        if (name !== "mermaid" || typeof body !== "string") throw new Error("Unknown component fence");
        return { kind: "component", name: "diagram", version: 1, line, fallbackSource: body, props: { source: body }, slots: {} };
      },
    });
    return { blocks, problems: [] };
  },
  get: (name, version) => name === "diagram" && version === 1 ? fencedDiagram : undefined,
};
