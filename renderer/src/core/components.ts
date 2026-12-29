import type { ComponentDefinition, Description, Json, Problem, Resource } from "../contract/component.domain.ts";
import { type Catalog, readBlocks } from "./catalog.ts";
import type { Block, ComponentBlock, Equation, Inline, Listing, SourceBlock } from "./model.domain.ts";

export interface ComponentData {
  readonly name: string;
  readonly version: number;
  readonly props: Json;
  readonly data: Json | undefined;
}

export interface ComponentResult {
  readonly description: Description;
  readonly definition?: ComponentDefinition;
  readonly data?: Json;
  readonly labels?: Json;
  readonly problems: readonly Problem[];
  readonly resources: readonly Resource[];
}

export function componentError(line: number, message: string): Problem {
  return { level: "error", code: "component", line, column: 1, message };
}

function fallback({ name, props }: ComponentBlock): string {
  if (typeof props === "string") return props;
  if (props && typeof props === "object") {
    if ("text" in props && typeof props["text"] === "string") return props["text"];
    if ("source" in props && typeof props["source"] === "string") return props["source"];
  }
  return name;
}

async function prepare(block: ComponentBlock, catalog: Catalog, lang: string, invalid: ReadonlySet<number>): Promise<ComponentResult> {
  const { name, version, props, line } = block;
  const problems: Problem[] = [];
  const collect = (items: readonly Problem[]) => {
    for (const item of items) problems.push({ ...item, line: line + item.line - 1 });
    return items.some(item => item.level === "error");
  };
  let description: Description = { text: fallback(block), targets: [], problems: [] };
  const failed = (): ComponentResult => ({ description, problems, resources: [] });
  try {
    const definition = catalog.get(name, version);
    if (!definition) {
      problems.push(componentError(line, `Unknown component ${name}@${version}.`));
      return failed();
    }
    const input = { props, lang };
    const result = await definition.describe(input);
    if (typeof result.text !== "string" || !Array.isArray(result.targets)) throw new Error("Invalid description");
    description = result;
    if (collect(description.problems) || invalid.has(line)) return failed();
    const prepared = await definition.prepare?.(input);
    if (prepared && collect(prepared.problems)) return failed();
    const words = definition.labels;
    const labels = words[lang] ?? words[lang.split("-")[0]!] ?? words["en"] ?? null;
    return {
      description, definition, labels, problems, resources: prepared?.resources ?? [],
      ...(prepared ? { data: prepared.data } : {}),
    };
  } catch {
    problems.push(componentError(line, `Could not prepare ${name}@${version}.`));
    return failed();
  }
}

/** A catalog can create or move ordinary content. Prepare the nodes that will actually be drawn. */
function collect(blocks: readonly Block[]) {
  const ordered: ComponentBlock[] = [];
  const listings: Listing[] = [];
  const equations: Equation[] = [];
  const inline = (unit: Inline): void => {
    if (unit.kind === "math") equations.push(unit);
    else if ("children" in unit) unit.children.forEach(inline);
  };
  const visit = (block: Block): void => {
    if ("content" in block) block.content.forEach(inline);
    if ("blocks" in block) block.blocks.forEach(visit);
    switch (block.kind) {
      case "component":
        ordered.push(block);
        for (const slot of Object.values(block.slots)) slot.forEach(visit);
        break;
      case "listing":
        listings.push(block);
        break;
      case "math":
        equations.push(block);
        break;
      case "list":
        for (const item of block.items) {
          item.content.forEach(inline);
          item.blocks.forEach(visit);
        }
        break;
      case "table":
        for (const row of [...block.head, ...block.rows]) {
          for (const cell of row) {
            cell.content.forEach(inline);
            cell.blocks.forEach(visit);
          }
        }
        break;
    }
  };
  blocks.forEach(visit);
  return { ordered, listings, equations };
}

export async function prepareComponents(tree: readonly SourceBlock[], catalog: Catalog, lang: string) {
  let blocks: readonly Block[];
  const problems: Problem[] = [];
  try {
    const result = await catalog.read(tree, lang);
    blocks = result.blocks;
    problems.push(...result.problems);
  } catch {
    problems.push(componentError(1, "Could not read the component catalog."));
    blocks = readBlocks(tree, {
      block: (raw, children) => ({
        kind: "component", name: raw.name, version: 0, line: raw.line,
        props: typeof raw.body === "string" ? raw.body : raw.head, slots: { body: children },
      }),
    });
  }
  const { ordered, listings, equations } = collect(blocks);
  const invalid = new Set(problems.filter(problem => problem.level === "error").map(problem => problem.line));
  const results = await Promise.all(ordered.map(block => prepare(block, catalog, lang, invalid)));
  const components = new Map<ComponentBlock, ComponentResult>();
  const resources: Resource[] = [];
  for (const [index, result] of results.entries()) {
    components.set(ordered[index]!, result);
    problems.push(...result.problems);
    resources.push(...result.resources);
  }
  return { blocks, components, problems, resources, listings, equations };
}
