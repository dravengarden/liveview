import type { ComponentDefinition, Problem } from "../../contract/component.domain.ts";
import { diagram } from "./diagram.ts";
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

export default {
  entry: {
    name: "diagram", version: 1, live: true, syntax: "fence", sourceFence: "mermaid",
    description: "Show a diagram from a Mermaid fence.",
    whenToUse: "Use to show connections or a sequence of messages.",
    props: { type: "object", properties: { source: { type: "string" } }, required: ["source"] },
    examples: [{ title: "A path", source: "```mermaid\nflowchart LR\n  A[Spring] --> B[River]\n```" }],
  },
  definition: fencedDiagram,
} as const;
