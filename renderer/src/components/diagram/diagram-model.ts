// What the source says, taken from Mermaid's own parser, and the comparison of a drawing with it.
// Runs at publish time.

import type { Mermaid } from "mermaid";
import type { Problem } from "../../contract/component.domain.ts";

/** One part of the source that the drawing must show. */
export interface Part {
  /** The engine's name of the part, which its drawing carries too. */
  readonly ast: string;
  /** What `data-target` holds: `node:A`, `edge:A>B`, `edge:A>B#2`, `group:G`, … */
  readonly key: string;
  readonly label: string;
  /** All words inside the part, when that is more than its label, as in a class. */
  readonly words?: string;
  /** For edges: the engine's names of both ends. */
  readonly ends?: readonly [from: string, to: string];
  /** For flowchart edges: how many ends have a head, and the line's pattern. */
  readonly heads?: number;
  readonly line?: string;
}

export interface Content {
  readonly kind: string;
  readonly title: string;
  readonly parts: readonly Part[];
  /** Words that belong to no part, such as the condition of an `alt`. */
  readonly loose: readonly string[];
  /** Everything it says, one relation or part each, in source order. */
  readonly statements: readonly string[];
}

export type Box = readonly [left: number, top: number, right: number, bottom: number];

/** What one drawing shows. */
export interface Drawn {
  readonly parts: ReadonlyMap<string, {
    readonly words: string;
    readonly heads: number;
    readonly line: string;
    readonly box: Box | null;
    readonly ends: readonly (readonly [number, number])[];
  }>;
  readonly words: string;
}

// ── Labels ────────────────────────────────────────────────────────────────

const ENTITIES: Readonly<Record<string, string>> = { quot: '"', amp: "&", lt: "<", gt: ">", nbsp: " ", apos: "'" };

const decode = (text: string): string =>
  text.replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/[&#]#?(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/[&#]([a-z]+);/gi, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole);

/** Only tags that format are taken away; `Vec<Message>` keeps every letter. */
const FORMAT_TAG = /<\/?(?:b|i|u|s|em|strong|small|sub|sup|code|span|font|div|p|center|del|mark)(?:\s[^<>]*)?\/?>/gi;

/** The words a reader sees for a label. */
export function shown(label: string, markdown = false): string {
  const text = decode(label.replace(/<br\s*\/?>/gi, " ").replace(/\\n/g, " ").replace(FORMAT_TAG, ""));
  return (markdown ? text.replace(/\*\*|__|(?<![\p{L}\p{N}])[*_]|[*_](?![\p{L}\p{N}])/gu, "") : text).replace(/\s+/g, " ").trim();
}

/** Line breaks and spaces are the layout's business. */
export const letters = (text: string): string => text.replace(/[\s\u200b]+/g, "");

// ── Reading the model ─────────────────────────────────────────────────────

interface FlowModel {
  readonly vertices: readonly { readonly id: string; readonly ast: string; readonly text: string; readonly labelType: string }[];
  readonly edges: readonly { readonly ast: string; readonly start: string; readonly end: string; readonly text: string; readonly labelType: string; readonly type: string; readonly stroke: string }[];
  readonly subgraphs: readonly { readonly id: string; readonly ast: string; readonly title: string; readonly labelType: string; readonly nodes: readonly string[] }[];
}
interface SequenceStatement {
  readonly kind: string;
  readonly ast?: string;
  readonly from?: string;
  readonly to?: string;
  readonly text?: string;
  readonly fragment?: string;
  readonly sections?: readonly { readonly label?: string; readonly statements: readonly SequenceStatement[] }[];
  readonly statements?: readonly SequenceStatement[];
}
interface SequenceModel {
  readonly participants: readonly { readonly id: string; readonly ast: string; readonly label: string }[];
  readonly boxes: readonly { readonly label?: string; readonly text?: string }[];
  readonly statements: readonly SequenceStatement[];
}
interface StateModel {
  readonly states: readonly { readonly id: string; readonly ast: string; readonly kind: string; readonly descriptions: readonly string[] }[];
  readonly transitions: readonly { readonly ast: string; readonly from: string; readonly to: string; readonly label: string }[];
  readonly notes: readonly { readonly ast: string; readonly target: string; readonly text: string }[];
}
interface Member {
  readonly kind: string;
  readonly visibility: string;
  readonly name: string;
  readonly parameters: string;
  readonly returnType: string;
}
interface ClassEnd {
  readonly id: string;
  readonly multiplicity?: string;
}
interface ClassModel {
  readonly classes: readonly { readonly id: string; readonly ast: string; readonly label: string; readonly type: string; readonly annotations: readonly string[]; readonly attributes: readonly Member[]; readonly methods: readonly Member[] }[];
  readonly relations: readonly { readonly ast: string; readonly start: ClassEnd; readonly end: ClassEnd; readonly label?: string }[];
  readonly namespaces: readonly { readonly ast: string; readonly label: string; readonly classes: readonly string[] }[];
  readonly notes: readonly { readonly ast: string; readonly text: string }[];
}
interface EntityModel {
  readonly entities: readonly { readonly id: string; readonly name: string; readonly alias: string; readonly attributes: readonly { readonly type: string; readonly name: string; readonly keys: readonly string[]; readonly comment: string }[] }[];
  readonly relationships: readonly { readonly id: string; readonly from: { readonly name: string }; readonly to: { readonly name: string }; readonly label: string }[];
}
interface TimelineModel {
  readonly sections: readonly { readonly ast: string; readonly text: string }[];
  readonly periods: readonly { readonly ast: string; readonly text: string; readonly section?: number; readonly events: readonly { readonly ast: string; readonly text: string }[] }[];
}

type Read = Omit<Content, "kind" | "title">;

/** Stable narration keys include `node:A`, `edge:A>B` and `edge:A>B#2`. */
export function targetKey(ast: string): string {
  const [, prefix, rest] = /^([a-z]+):(.*)$/s.exec(ast) ?? [];
  if (prefix === "n" || prefix === "p") return `node:${rest}`;
  if (prefix === "e" || prefix === "m") return `edge:${rest}`;
  if (prefix === "s") return `group:${rest}`;
  return ast;
}

const quoted = (label: string): string => (/→|;|: /.test(label) ? `“${label}”` : label);

/** Each relation once, then the nodes that stand alone, then the groups. */
function graphStatements(
  nodes: readonly Part[],
  edges: readonly Part[],
  groups: readonly { readonly label: string; readonly members: readonly string[] }[],
): readonly string[] {
  const name = new Map(nodes.map((node) => [node.ast, quoted(node.words ?? node.label)]));
  const linked = new Set(edges.flatMap((edge) => edge.ends ?? []));
  const first = new Set<string>();
  // A class or table says its whole content once, and its name after that.
  const say = (ast: string): string => {
    const node = nodes.find((candidate) => candidate.ast === ast);
    if (!node) return groups.find((group) => `s:${group.label}` === ast)?.label ?? targetKey(ast).replace(/^\w+:/, "");
    if (first.has(ast)) return quoted(node.label);
    first.add(ast);
    return name.get(ast) ?? node.label;
  };
  return [
    ...edges.map((edge) => {
      const [from, to] = edge.ends ?? ["", ""];
      return `${say(from)} → ${say(to)}${edge.label === "" ? "" : `: ${edge.label}`}`;
    }),
    ...nodes.filter((node) => !linked.has(node.ast)).map((node) => say(node.ast)).filter((text) => text !== ""),
    ...groups.map((group) => `${quoted(group.label)}: ${group.members.join(", ")}`),
  ];
}

function readFlow(model: FlowModel): Read {
  // A line that names a group also makes a vertex, which nobody sees.
  const named = new Set(model.subgraphs.map((group) => group.id));
  const vertices = model.vertices.filter((vertex) => !named.has(vertex.id));
  // A `style` line for an unknown node draws a box, in Mermaid as here; the engine warns about it.
  const nodes = vertices.map((vertex): Part => ({ ast: vertex.ast, key: `node:${vertex.id}`, label: shown(vertex.text, vertex.labelType === "markdown") }));
  const groups = model.subgraphs.map((group): Part => ({ ast: group.ast, key: targetKey(group.ast), label: shown(group.title, group.labelType === "markdown") }));
  const ast = new Map([...model.subgraphs, ...vertices].map((part) => [part.id, part.ast]));
  const edges = model.edges.filter((edge) => edge.stroke !== "invisible").map((edge): Part => ({
    ast: edge.ast,
    key: targetKey(edge.ast),
    label: shown(edge.text, edge.labelType === "markdown"),
    ends: [ast.get(edge.start) ?? edge.start, ast.get(edge.end) ?? edge.end],
    heads: edge.type === "arrow_open" ? 0 : edge.type.startsWith("double_") ? 2 : 1,
    line: edge.stroke,
  }));
  const label = new Map([...nodes, ...groups].map((part) => [part.ast, part.label]));
  return {
    parts: [...nodes, ...edges, ...groups],
    loose: [],
    statements: graphStatements([...nodes, ...groups.filter((group) => edges.some((edge) => edge.ends?.includes(group.ast)))], edges, model.subgraphs.map((group) => ({
      label: shown(group.title, group.labelType === "markdown"),
      members: group.nodes.map((id) => quoted(label.get(ast.get(id) ?? "") ?? id)),
    }))),
  };
}

function readSequence(model: SequenceModel): Read {
  const nodes = model.participants.map((actor): Part => ({ ast: actor.ast, key: targetKey(actor.ast), label: shown(actor.label) }));
  const name = new Map(model.participants.map((actor) => [actor.id, quoted(shown(actor.label))]));
  const parts: Part[] = [...nodes];
  const loose: string[] = [];
  const statements: string[] = [`${nodes.map((node) => quoted(node.label)).join(", ")}`];
  for (const box of model.boxes) {
    const label = shown(box.label ?? box.text ?? "");
    if (label !== "") {
      loose.push(label);
      statements.push(label);
    }
  }
  const visit = (list: readonly SequenceStatement[]): void => {
    for (const item of list) {
      const text = shown(item.text ?? "");
      if (item.kind === "message" && item.ast && item.from !== undefined && item.to !== undefined) {
        parts.push({ ast: item.ast, key: targetKey(item.ast), label: text, ends: [`p:${item.from}`, `p:${item.to}`] });
        statements.push(`${name.get(item.from) ?? item.from} → ${name.get(item.to) ?? item.to}${text === "" ? "" : `: ${text}`}`);
      } else if (item.kind === "note" && item.ast) {
        parts.push({ ast: item.ast, key: item.ast, label: text });
        statements.push(text);
      }
      for (const section of item.sections ?? []) {
        const condition = shown(section.label ?? "");
        // A `rect` keeps its colour where the others keep their condition.
        if (item.fragment !== "rect") {
          if (condition !== "") loose.push(condition);
          statements.push([item.fragment, condition].filter((word) => word).join(" "));
        }
        visit(section.statements);
      }
      if (item.statements) visit(item.statements);
    }
  };
  visit(model.statements);
  return { parts, loose, statements };
}

function readState(model: StateModel): Read {
  const ast = new Map(model.states.map((state) => [state.id, state.ast]));
  const parts = model.states.map((state): Part => ({
    ast: state.ast,
    key: targetKey(state.ast),
    label: state.kind === "plain" || state.kind === "composite" ? shown(state.descriptions.join(" ") || state.id) : "",
  }));
  const edges = model.transitions.map((edge): Part => ({ ast: edge.ast, key: targetKey(edge.ast), label: shown(edge.label), ends: [ast.get(edge.from) ?? edge.from, ast.get(edge.to) ?? edge.to] }));
  const notes = model.notes.map((note): Part => ({ ast: note.ast, key: note.ast, label: shown(note.text) }));
  // The start and end marks have no words of their own.
  const marks = new Map(model.states.filter((state) => state.kind === "start" || state.kind === "end").map((state) => [state.ast, state.kind === "start" ? "●" : "◎"]));
  const named = parts.map((part): Part => ({ ...part, label: part.label || (marks.get(part.ast) ?? targetKey(part.ast).slice(5)) }));
  return { parts: [...parts, ...edges, ...notes], loose: [], statements: [...graphStatements(named, edges, []), ...notes.map((note) => note.label)] };
}

const generic = (text: string): string => shown(text.replace(/~([^~]*)~/g, "<$1>"));

function readClass(model: ClassModel): Read {
  const nodes = model.classes.map((entry): Part => {
    const label = generic(entry.label) + (entry.type ? `<${generic(entry.type)}>` : "");
    const members = [...entry.attributes, ...entry.methods].map((member) =>
      `${member.visibility}${generic(member.name)}${member.kind === "method" ? `(${generic(member.parameters)})${member.returnType ? ` : ${generic(member.returnType)}` : ""}` : ""}`
    );
    return { ast: entry.ast, key: targetKey(entry.ast), label, words: [...entry.annotations.map((text) => `«${text}»`), label, ...members].join(" ") };
  });
  const edges = model.relations.map((edge): Part => ({ ast: edge.ast, key: targetKey(edge.ast), label: shown(edge.label ?? ""), ends: [`n:${edge.start.id}`, `n:${edge.end.id}`] }));
  const groups = model.namespaces.map((group): Part => ({ ast: group.ast, key: targetKey(group.ast), label: shown(group.label) }));
  const notes = model.notes.map((note): Part => ({ ast: note.ast, key: note.ast, label: shown(note.text) }));
  const counts = model.relations.flatMap((edge) => [edge.start.multiplicity ?? "", edge.end.multiplicity ?? ""]).map((text) => shown(text)).filter((text) => text !== "");
  return {
    parts: [...nodes, ...edges, ...groups, ...notes],
    loose: counts,
    statements: [...graphStatements(nodes, edges, model.namespaces.map((group) => ({ label: shown(group.label), members: group.classes }))), ...counts, ...notes.map((note) => note.label)],
  };
}

function readEntities(model: EntityModel): Read {
  const nodes = model.entities.map((entity): Part => {
    const label = shown(entity.alias || entity.name);
    const rows = entity.attributes.map((row) => shown([row.type, row.name, row.keys.join(", "), row.comment].filter((word) => word !== "").join(" ")));
    return { ast: entity.id, key: targetKey(entity.id), label, words: [label, ...rows].join(" ") };
  });
  const edges = model.relationships.map((edge): Part => ({ ast: edge.id, key: targetKey(edge.id), label: shown(edge.label), ends: [`n:${edge.from.name}`, `n:${edge.to.name}`] }));
  return { parts: [...nodes, ...edges], loose: [], statements: graphStatements(nodes, edges, []) };
}

function readTimeline(model: TimelineModel): Read {
  const part = (item: { readonly ast: string; readonly text: string }): Part => ({ ast: item.ast, key: item.ast, label: shown(item.text) });
  const statements: string[] = [];
  let section: number | undefined;
  for (const period of model.periods) {
    if (period.section !== section) {
      section = period.section;
      const text = shown(model.sections[section ?? -1]?.text ?? "");
      if (text !== "") statements.push(text);
    }
    statements.push(`${quoted(shown(period.text))}: ${period.events.map((event) => shown(event.text)).join(", ")}`);
  }
  return { parts: [...model.sections.map(part), ...model.periods.flatMap((period) => [part(period), ...period.events.map(part)])], loose: [], statements };
}

/** The engine leaves its model untyped, so each kind we publish is described above. */
function readKind(kind: string, model: unknown): Read {
  // SAFETY: the shapes above are those of the pinned engine; the comparison and its tests over every kind fail if one changes.
  if (/^(flowchart|graph)/.test(kind)) return readFlow(model as FlowModel);
  if (kind.startsWith("sequence")) return readSequence(model as SequenceModel);
  if (kind.startsWith("state")) return readState(model as StateModel);
  if (kind.startsWith("class")) return readClass(model as ClassModel);
  if (kind.startsWith("er")) return readEntities(model as EntityModel);
  if (kind.startsWith("timeline")) return readTimeline(model as TimelineModel);
  throw new Error(`No comparison exists for a ${kind} diagram, so it cannot be published`);
}

/** Reads the author's source. The drawing never decides what the diagram says. */
export async function readSource(mermaid: Mermaid, source: string): Promise<Content> {
  const { diagramType, parse } = await mermaid.prepare(source);
  const read = readKind(diagramType, parse.model);
  // SAFETY: optional in every kind of model.
  const title = shown((parse.model as { readonly title?: string }).title ?? "");
  return { kind: diagramType, title, ...read, statements: title === "" ? read.statements : [title, ...read.statements] };
}

// ── Comparing ─────────────────────────────────────────────────────────────

/** How far a line may stop from its node. Class and entity heads are longer than arrowheads. */
const reach = (kind: string): number => (/^(class|er)/.test(kind) ? 26 : 14);
const touches = (box: Box, [x, y]: readonly [number, number], near: number): boolean => x > box[0] - near && x < box[2] + near && y > box[1] - near && y < box[3] + near;

/** Everything the source says that the drawing does not, and the reverse. */
export function compare(content: Content, drawn: Drawn): readonly Problem[] {
  const problems: Problem[] = [];
  const add = (code: string, message: string): void => void problems.push({ level: "error", line: 1, column: 1, code, message });
  const near = reach(content.kind);
  const expected = new Set(content.parts.map((part) => part.ast));
  if (expected.size !== content.parts.length) add("DIAGRAM_AMBIGUOUS_PART", "Two parts have the same name");
  for (const part of content.parts) {
    const found = drawn.parts.get(part.ast);
    if (!found) {
      add("DIAGRAM_PART_LOST", `${part.key} is not drawn`);
      continue;
    }
    const words = letters(part.words ?? part.label);
    if (letters(found.words) !== words) add("DIAGRAM_TEXT_DIFFERS", `${part.key} says "${found.words}", not "${part.words ?? part.label}"`);
    if (part.heads !== undefined && part.heads !== found.heads) add("DIAGRAM_HEADS_DIFFER", `${part.key} has ${found.heads} heads, not ${part.heads}`);
    if (part.line !== undefined && part.line !== found.line) add("DIAGRAM_LINE_DIFFERS", `${part.key} is ${found.line}, not ${part.line}`);
    if (part.ends) {
      const [from, to] = part.ends.map((ast) => drawn.parts.get(ast)?.box);
      const start = found.ends[0];
      const end = found.ends.at(-1);
      if (!start || !end || (from && !touches(from, start, near)) || (to && !touches(to, end, near))) {
        add("DIAGRAM_EDGE_ASTRAY", `${part.key} does not join its ends`);
      }
    }
  }
  for (const ast of drawn.parts.keys()) if (!expected.has(ast)) add("DIAGRAM_PART_ADDED", `${ast} is drawn but not in the source`);
  const all = letters(drawn.words);
  const count = (text: string): number => all.split(text).length - 1;
  for (const text of new Set([...content.loose, ...(content.title === "" ? [] : [content.title])].map(letters))) {
    const wanted = content.loose.filter((item) => letters(item) === text).length;
    if (count(text) < Math.max(1, wanted)) add("DIAGRAM_TEXT_LOST", `"${text}" is not drawn`);
  }
  return problems;
}
