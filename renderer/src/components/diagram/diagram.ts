import type { ComponentDefinition, Input } from "../../contract/component.domain.ts";
import { labels, view } from "./diagram.view.ts";

function sourceOf({ props }: Input): string {
  if (props && typeof props === "object" && "source" in props && typeof props["source"] === "string") return props["source"];
  throw new TypeError("Expected diagram source");
}

export const diagram = {
  labels,
  live: true,
  async describe(input) {
    const { describeDiagram } = await import("./render-diagram.ts");
    return describeDiagram(sourceOf(input));
  },
  async prepare(input) {
    const { prepareDiagram } = await import("./render-diagram.ts");
    return prepareDiagram(sourceOf(input));
  },
  view,
} satisfies ComponentDefinition;
