// Draws a Mermaid diagram to static SVG and checks the drawing against the source. Runs at publish time, in Node or Bun, and must not reach
// the reader's bundle.

import { createMermaid, MermaidError, type ExtensionPlugin, type InitializeConfig, type Mermaid } from "mermaid";
import { type Box, compare, type Content, type Drawn, readSource } from "./diagram-model.ts";
import {
  type DiagramKind,
  escapeHtml,
  type PreparedDiagram,
  toneOf,
  toneStyle,
} from "./diagram.domain.ts";
import { interTable } from "./inter-table.ts";
import type { Description, Problem } from "../../contract/component.domain.ts";

type Tree = Parameters<NonNullable<ExtensionPlugin["postRender"]>>[0];
type TreeNode = Tree["root"];

/** The width a phone column offers, and the one a desktop column does. base.css switches at 600. */
const NARROW = 344;
const WIDE = 720;

const CONFIG: InitializeConfig = {
  securityLevel: "strict",
  deterministic: true,
  fontTables: [interTable],
  fontFamily: "Inter Variable",
  theme: "neo",
  output: { cssVariables: true, dataAst: true },
  themeVariables: {
    fontSize: "14px",
    fontWeight: 500,
    radius: 14,
    strokeWidth: 1,
    useGradient: false,
    nodePaddingX: 20,
    nodePaddingY: 14,
    stadiumPaddingX: 36,
    stadiumPaddingY: 26,
    hexagonPaddingX: 40,
    hexagonPaddingY: 28,
    arrowheadGap: 4,
    arrowheadLength: 5,
    arrowheadWidth: 9,
  },
  flowchart: { wrappingWidth: 190, minNodeWidth: 40, nodeSpacing: 32, rankSpacing: 44, diagramPadding: 4, subGraphTitleMargin: { top: 4, bottom: 10 } },
  state: { nodeSpacing: 32, rankSpacing: 44 },
  sequence: { wrap: true, mirrorActors: false, actorMargin: 36, height: 44, width: 130, diagramMarginX: 4, diagramMarginY: 4 },
};

/** The widest drawing a phone shows whole: labels are then 11 px. */
const NARROW_LIMIT = NARROW / 0.78;

const NARROW_CONFIG: InitializeConfig = {
  state: { nodeSpacing: 20, rankSpacing: 40 },
  sequence: { width: 96, actorMargin: 14, wrapPadding: 6, noteMargin: 8 },
};

interface Drawing {
  readonly svg: string;
  readonly kind: DiagramKind;
  readonly problems: readonly Problem[];
}

const TRIANGLE = /^M([-\d.]+),([-\d.]+)L([-\d.]+),([-\d.]+)L([-\d.]+),([-\d.]+)Z$/;

function textIn(tree: Tree, node: TreeNode): string {
  const own = tree.textOf(node);
  if (own !== undefined) return own;
  const parts = tree.children(node).map((child) => textIn(tree, child));
  return parts.join(tree.tag(node) === "text" ? " " : "\n").replace(/\s+/g, " ").trim();
}

const hasClass = (tree: Tree, node: TreeNode, name: string): boolean =>
  (tree.getAttr(node, "class") ?? "").split(" ").includes(name);

/** Sets or, with undefined, removes an attribute. */
function paint(tree: Tree, node: TreeNode, name: Parameters<Tree["getAttr"]>[1], value: string | undefined): void {
  // SAFETY: the engine brands values it has checked and exports no constructor for them; it checks
  // the whole tree against its allow-list again after this hook, so a bad value fails the render.
  tree.setAttr(node, name, value as never);
}

const SURFACE = new Set(["rect", "polygon", "path", "circle", "ellipse"]);

/** Authored colours become a tone of the theme: hue and emphasis stay, contrast is ours. */
function retone(tree: Tree, group: TreeNode): void {
  const parts = tree.children(group);
  const surfaces = parts.filter((part) => SURFACE.has(tree.tag(part) ?? ""));
  const texts = parts.filter((part) => tree.tag(part) === "text");
  const painted = surfaces.map((part) => toneOf(tree.getAttr(part, "fill") ?? "")).find((tone) => tone !== null);
  const outlined = surfaces.map((part) => toneOf(tree.getAttr(part, "stroke") ?? "")).find((tone) => tone !== null);
  const inked = texts.map((part) => toneOf(tree.getAttr(part, "fill") ?? "")).find((tone) => tone !== null);
  const tone = painted ?? (outlined ? { ...outlined, depth: 0 } : undefined) ?? (inked ? { ...inked, depth: 0 } : undefined);
  if (tone) {
    const style = tree.getAttr(group, "style");
    paint(tree, group, "style", (style ? `${style};` : "") + toneStyle(tone));
    paint(tree, group, "class", `${tree.getAttr(group, "class") ?? ""} dg-toned`.trim());
  }
  if (!tone) return;
  for (const part of surfaces) {
    for (const [name, value] of [["fill", "var(--dg-fill)"], ["stroke", "var(--dg-border)"]] as const) {
      const authored = tree.getAttr(part, name);
      if (authored !== undefined && authored !== "none") paint(tree, part, name, value);
    }
  }
  for (const part of texts) paint(tree, part, "fill", "var(--dg-ink)");
}

/** A filled triangle becomes an open arrowhead whose line reaches the tip. */
function openArrowhead(tree: Tree, marker: TreeNode): void {
  const shape = TRIANGLE.exec(tree.getAttr(marker, "d") ?? "");
  if (!shape) return;
  // SAFETY: TRIANGLE captures three coordinate pairs.
  const [tx, ty, ax, ay, bx, by] = shape.slice(1).map(Number) as [number, number, number, number, number, number];
  const fill = tree.getAttr(marker, "fill");
  paint(tree, marker, "d", `M${ax},${ay}L${tx},${ty}L${bx},${by}M${(ax + bx) / 2},${(ay + by) / 2}L${tx},${ty}`);
  paint(tree, marker, "fill", "none");
  paint(tree, marker, "stroke", fill ?? "currentColor");
  paint(tree, marker, "stroke-linejoin", "round");
}

/** The corner points of the drawn lines; their curves stay within a few pixels of these. */
function lines(tree: Tree): readonly (readonly (readonly [number, number])[])[] {
  return tree.find({ class: "edge" }).flatMap((edge) =>
    tree.children(edge).filter((part) => tree.tag(part) === "path" && !hasClass(tree, part, "marker")).map((part) =>
      [...(tree.getAttr(part, "d") ?? "").matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((point) => [Number(point[1]), Number(point[2])] as const)
    )
  );
}

/** Moves a group's title to the first of left, middle and right that no line runs through. */
function placeTitle(tree: Tree, cluster: TreeNode, drawn: ReturnType<typeof lines>): void {
  const box = tree.children(cluster).find((part) => tree.tag(part) === "rect");
  const title = tree.children(cluster).find((part) => tree.tag(part) === "text");
  if (!box || !title) return;
  // SAFETY: map preserves the three attributes and their order.
  const [x, y, width] = (["x", "y", "width"] as const).map((name) => Number(tree.getAttr(box, name) ?? 0)) as [number, number, number];
  const rows = Math.max(1, tree.children(title).filter((part) => tree.tag(part) === "tspan").length);
  if (rows > 1) return;
  // Wide enough for its semibold letters; the engine sized the box for the same text.
  const length = [...textIn(tree, title)].reduce((sum, letter) => sum + (letter > "\u2e7f" ? 14 : 8.2), 0);
  const top = y + 6;
  const bottom = y + 30;
  const free = (left: number): boolean =>
    !drawn.some((points) => points.some((point, i) => {
      const next = points[i + 1];
      return next !== undefined &&
        Math.max(point[0], next[0]) > left - 4 && Math.min(point[0], next[0]) < left + length + 4 &&
        Math.max(point[1], next[1]) > top && Math.min(point[1], next[1]) < bottom;
    }));
  const places = [
    { left: x + 14, at: x + 14, anchor: "start" },
    { left: x + (width - length) / 2, at: x + width / 2, anchor: "middle" },
    { left: x + width - 14 - length, at: x + width - 14, anchor: "end" },
  ];
  const place = (length + 28 > width ? undefined : places.find((candidate) => free(candidate.left))) ?? places[1];
  if (!place) return;
  paint(tree, title, "x", String(Math.round(place.at * 100) / 100));
  paint(tree, title, "text-anchor", place.anchor);
}

/** Timelines take a literal palette from the engine; periods and events get the theme's instead. */
function retoneTimeline(tree: Tree): void {
  for (const box of tree.find({ class: "timeline-node" })) {
    const id = tree.getAttr(box, "data-id") ?? "";
    const [fill, border, ink] = id.startsWith("sec:")
      ? ["var(--dg-group)", "var(--dg-group-border)", "var(--dg-ink-plain)"] as const
      : [id.startsWith("ev:") ? "var(--dg-canvas)" : "var(--dg-fill)", "var(--dg-border)", "var(--dg-ink)"] as const;
    for (const part of tree.children(box)) {
      const tag = tree.tag(part);
      if (tag === "path") {
        paint(tree, part, "fill", fill);
        paint(tree, part, "stroke", border);
      } else if (tag === "line") paint(tree, part, "stroke", "none");
      else if (tag === "text") paint(tree, part, "fill", ink);
    }
  }
  for (const wrapper of tree.find({ class: "lineWrapper" })) {
    for (const part of tree.children(wrapper)) {
      if (tree.tag(part) === "line") {
        paint(tree, part, "stroke", "var(--dg-line)");
        paint(tree, part, "stroke-width", "1.5");
      } else paint(tree, part, "fill", "var(--dg-line)");
    }
  }
}

const drawingStyle: ExtensionPlugin = {
  kind: "extension",
  id: "dg-style",
  postRender(tree, context) {
    if (context.diagram === "timeline") retoneTimeline(tree);
    for (const node of tree.find({ class: "node" })) {
      retone(tree, node);
      for (const part of tree.children(node)) {
        if (tree.tag(part) !== "rect") continue;
        const square = tree.getAttr(part, "rx") === undefined && context.diagram !== "er";
        if (square || context.diagram === "state") paint(tree, part, "rx", "12");
      }
    }
    const drawn = context.diagram === "flowchart" ? lines(tree) : [];
    for (const cluster of tree.find({ class: "cluster" })) {
      retone(tree, cluster);
      if (context.diagram === "flowchart") placeTitle(tree, cluster, drawn);
      for (const part of tree.children(cluster)) if (tree.tag(part) === "rect") paint(tree, part, "rx", "16");
    }
    for (const label of tree.find({ class: "edgeLabel" })) {
      for (const part of tree.children(label)) {
        if (tree.tag(part) !== "rect") continue;
        paint(tree, part, "rx", String(Math.min(13, Number(tree.getAttr(part, "height") ?? 0) / 2)));
        paint(tree, part, "stroke", "var(--dg-chip-border)");
      }
    }
    for (const note of tree.find((node) => tree.tag(node) === "rect" && hasClass(tree, node, "note"))) paint(tree, note, "rx", "8");
    for (const actor of tree.find((node) => tree.tag(node) === "rect" && hasClass(tree, node, "actor"))) {
      paint(tree, actor, "rx", "12");
      paint(tree, actor, "ry", undefined);
    }
    for (const rect of tree.find((node) => tree.tag(node) === "rect" && hasClass(tree, node, "rect"))) {
      const tone = toneOf(tree.getAttr(rect, "fill") ?? "");
      if (!tone) continue;
      paint(tree, rect, "style", toneStyle(tone));
      paint(tree, rect, "class", "rect dg-toned dg-band");
      paint(tree, rect, "fill", "var(--dg-fill)");
      paint(tree, rect, "rx", "12");
    }
    if (context.diagram === "flowchart" || context.diagram === "state") {
      for (const marker of tree.find({ class: "marker" })) openArrowhead(tree, marker);
    }
    for (const edge of tree.find({ class: "edge" })) {
      for (const part of tree.children(edge)) {
        const tone = toneOf(tree.getAttr(part, "stroke") ?? "");
        if (!tone) continue;
        paint(tree, part, "stroke", "var(--dg-line-toned)");
        paint(tree, part, "style", toneStyle(tone));
      }
    }
  },
};

const numbers = (text: string): readonly number[] => (text.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);

const PATH_LENGTHS: Readonly<Record<string, number>> = { M: 2, L: 2, T: 2, S: 4, Q: 4, C: 6, A: 7, H: 1, V: 1 };

/** Where each segment of a path ends, and how high a wide arc, the lid of a cylinder, rises. */
function pathPoints(d: string): readonly (readonly [number, number])[] {
  const points: (readonly [number, number])[] = [];
  let [x, y] = [0, 0];
  for (const [, letter = "", rest = ""] of d.matchAll(/([MLTSQCAHV])([^MLTSQCAHVZ]*)/gi)) {
    const name = letter.toUpperCase();
    const relative = letter !== name;
    const values = numbers(rest);
    const size = PATH_LENGTHS[name] ?? 2;
    for (let i = size; i <= values.length; i += size) {
      const last = values[i - 1] ?? 0;
      if (name === "H") x = relative ? x + last : last;
      else if (name === "V") y = relative ? y + last : last;
      else [x, y] = relative ? [x + (values[i - 2] ?? 0), y + last] : [values[i - 2] ?? 0, last];
      points.push([x, y]);
      const [rx = 0, ry = 0] = values.slice(i - size);
      if (name === "A" && rx > 2 * ry) points.push([x, y - ry], [x, y + ry], [x, y]);
    }
  }
  return points;
}

/** The outline of a shape. */
function boxOf(tree: Tree, node: TreeNode): Box | null {
  const xs: number[] = [];
  const ys: number[] = [];
  const visit = (part: TreeNode, dx: number, dy: number): void => {
    const at = (name: Parameters<Tree["getAttr"]>[1]): number => Number(tree.getAttr(part, name) ?? 0);
    const tag = tree.tag(part);
    const [mx = 0, my = 0] = numbers(/translate\(([^)]*)\)/.exec(tree.getAttr(part, "transform") ?? "")?.[1] ?? "");
    const [ox, oy] = [dx + mx, dy + my];
    if (tag === "rect") {
      xs.push(ox + at("x"), ox + at("x") + at("width"));
      ys.push(oy + at("y"), oy + at("y") + at("height"));
    } else if (tag === "circle") {
      xs.push(ox + at("cx") - at("r"), ox + at("cx") + at("r"));
      ys.push(oy + at("cy") - at("r"), oy + at("cy") + at("r"));
    } else if (tag === "ellipse") {
      xs.push(ox + at("cx") - at("rx"), ox + at("cx") + at("rx"));
      ys.push(oy + at("cy") - at("ry"), oy + at("cy") + at("ry"));
    } else if (tag === "polygon") {
      numbers(tree.getAttr(part, "points") ?? "").forEach((value, i) => i % 2 ? ys.push(oy + value) : xs.push(ox + value));
    } else if (tag === "path") {
      for (const [x, y] of pathPoints(tree.getAttr(part, "d") ?? "")) {
        xs.push(ox + x);
        ys.push(oy + y);
      }
    }
    if (tag === "g") for (const child of tree.children(part)) visit(child, ox, oy);
  };
  visit(node, 0, 0);
  return xs.length === 0 ? null : [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Messages join the line below a participant, at any height. */
function lifeline(tree: Tree, participant: TreeNode): Box | null {
  const line = tree.children(participant).find((part) => hasClass(tree, part, "actor-line"));
  if (!line) return null;
  const x = Number(tree.getAttr(line, "x1"));
  return [x, -Infinity, x, Infinity];
}

/** Reads back what was drawn. */
function reader(into: (drawn: Drawn, kind: string) => void): ExtensionPlugin {
  return {
    kind: "extension",
    id: "dg-read",
    postRender(tree, context) {
      const parts = new Map<string, NonNullable<ReturnType<Drawn["parts"]["get"]>>>();
      const edgeLabels = new Map(tree.find({ class: "edgeLabel" }).map((node) => [tree.getAttr(node, "data-id"), textIn(tree, node)]));
      for (const element of tree.find((node) => tree.getAttr(node, "data-ast") !== undefined && tree.tag(node) === "g")) {
        const ast = tree.getAttr(element, "data-ast") ?? "";
        // Rows of a table belong to its node; the parts of a composite state and fragments have no words of their own.
        if (/^(a|r|f|st|b|box):/.test(ast) || hasClass(tree, element, "edge-thickness-invisible")) continue;
        const isEdge = /^[em]:/.test(ast);
        const children = tree.children(element);
        const line = children.find((part) => ["path", "line"].includes(tree.tag(part) ?? "") && !hasClass(tree, part, "marker"));
        const ends = !isEdge || line === undefined ? [] : tree.tag(line) === "line"
          ? [[Number(tree.getAttr(line, "x1")), Number(tree.getAttr(line, "y1"))] as const, [Number(tree.getAttr(line, "x2")), Number(tree.getAttr(line, "y2"))] as const]
          : endsOf(tree.getAttr(line, "d") ?? "");
        const messages = children.filter((child) => hasClass(tree, child, "messageText")).map((child) => textIn(tree, child)).join(" ");
        const actor = children.find((child) => hasClass(tree, child, "actor-top"));
        parts.set(ast, {
          words: isEdge ? edgeLabels.get(tree.getAttr(element, "data-id")) ?? messages : wordsOf(tree, actor ?? element),
          heads: children.filter((part) => hasClass(tree, part, "marker")).length,
          line: hasClass(tree, element, "edge-thickness-thick") ? "thick" : hasClass(tree, element, "edge-pattern-dotted") ? "dotted" : "normal",
          box: actor ? lifeline(tree, element) : boxOf(tree, element),
          ends,
        });
      }
      into({ parts, words: textIn(tree, tree.root) }, context.diagram);
    },
  };
}

/** A node's words with its name first; tables draw their name last. */
function wordsOf(tree: Tree, node: TreeNode): string {
  const own = tree.children(node).filter((part) => hasClass(tree, part, "name"));
  if (own.length === 0) return textIn(tree, node);
  const rest = tree.children(node).filter((part) => !own.includes(part));
  return [...own, ...rest].map((part) => textIn(tree, part)).join(" ").trim();
}

function endsOf(d: string): readonly (readonly [number, number])[] {
  const points = pathPoints(d);
  const [first, last] = [points[0], points.at(-1)];
  return first && last ? [first, last] : [];
}

const unescapeXml = (text: string): string =>
  text.replace(/&(lt|gt|quot|amp);/g, (_, name: "lt" | "gt" | "quot" | "amp") => ({ lt: "<", gt: ">", quot: '"', amp: "&" })[name]);

/** Adds the attributes the engine's allow-list refuses. Its serialiser is canonical, so this is safe. */
function addTargets(svg: string, content: Content): string {
  const parts = new Map(content.parts.map((part) => [part.ast, part]));
  // An edge's label is drawn apart from it, but lights up with it.
  const edges = new Map([...svg.matchAll(/<g [^>]*?data-id="([^"]*)" data-ast="(e:[^"]*)"/g)].map((match) => [match[1], parts.get(unescapeXml(match[2] ?? ""))?.key]));
  const labelled = svg.replace(/<g class="edgeLabel" data-id="([^"]*)"/g, (whole, id: string) => {
    const key = edges.get(id);
    return key ? `${whole} data-target="${escapeHtml(key)}"` : whole;
  });
  return labelled.replace(/ data-ast="([^"]*)"/g, (_, ast: string) => {
    const part = parts.get(unescapeXml(ast));
    return part ? ` data-target="${escapeHtml(part.key)}"` : "";
  });
}

/** Draws group titles after the lines, so that a line which must cross one passes behind it. */
function raiseTitles(svg: string): string {
  let titles = "";
  const lowered = svg.replace(/<g (class="cluster(?: [^"]*)?")([^>]*)>(<rect [^>]*\/>)(<text class="cluster-label".*?<\/text>)<\/g>/gs, (_, name: string, rest: string, box: string, title: string) => {
    titles += `<g ${name.replace('"cluster', '"dg-title')}${rest}>${title}</g>`;
    return `<g ${name}${rest}>${box}</g>`;
  });
  const at = titles === "" ? -1 : lowered.search(/<g class="(?:edgeLabels|nodes)"/);
  return at < 0 ? svg : lowered.slice(0, at) + titles + lowered.slice(at);
}

/** Pointed boxes for decisions: a true diamond needs three times the height for the same words. */
async function withCompactDecisions(mermaid: Mermaid, source: string): Promise<string> {
  const { diagramType } = await mermaid.parse(source);
  if (!diagramType.startsWith("flowchart")) return source;
  const { parse } = await mermaid.prepare(source);
  // SAFETY: the engine leaves the model untyped; anything unexpected yields no ids.
  const { vertices } = parse.model as { readonly vertices?: readonly { readonly id: string; readonly type?: string }[] };
  const ids = (vertices ?? []).filter((vertex) => vertex.type === "diamond").map((vertex) => vertex.id);
  if (ids.length === 0) return source;
  const compact = `${source.trimEnd()}\n${ids.map((id) => `${id}@{ shape: hex }`).join("\n")}\n`;
  return (await mermaid.parse(compact, { suppressErrors: true })) ? compact : source;
}

async function draw(source: string, content: Content, width: number | undefined, extra: InitializeConfig): Promise<Drawing> {
  const mermaid = createMermaid();
  let drawn: Drawn | undefined;
  await mermaid.registerPlugins([drawingStyle, reader((value) => { drawn = value; })]);
  mermaid.initialize({ ...CONFIG, ...extra, sequence: { ...CONFIG.sequence, ...extra.sequence } });
  const result = await mermaid.render("dg", await withCompactDecisions(mermaid, source), width === undefined ? {} : { availableWidth: width });
  if (!drawn) throw new Error("The engine drew nothing to read");
  return {
    svg: raiseTitles(addTargets(result.svg, content)),
    kind: kindOf(content),
    problems: [
      ...compare(content, drawn),
      ...result.warnings.map(({ range, code, message }): Problem => {
        const lines = source.slice(0, range?.start ?? 0).split("\n");
        return { level: "information", line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1, code, message };
      }),
    ],
  };
}

const KINDS = ["sequence", "state", "class", "er", "timeline"] as const satisfies readonly DiagramKind[];
const kindOf = (content: Content): DiagramKind => KINDS.find((kind) => content.kind.startsWith(kind)) ?? "flowchart";

const sizeOf = (svg: string): readonly [number, number] => {
  const box = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svg);
  return [Number(box?.[1] ?? 0), Number(box?.[2] ?? 0)];
};

const narrowFlow = (wrappingWidth: number): InitializeConfig => ({
  ...NARROW_CONFIG,
  flowchart: { ...CONFIG.flowchart, nodeSpacing: 20, rankSpacing: 38, wrappingWidth },
});

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;

/** Labels whose last line is a single Chinese or Japanese letter left over from the line above. */
const widows = (svg: string): number =>
  [...svg.matchAll(/<text[^>]*>((?:<tspan[^>]*>[^<]*<\/tspan>){2,})<\/text>/g)].filter(([, rows = ""]) => {
    const last = [...rows.matchAll(/>([^<]+)</g)].at(-1)?.[1] ?? "";
    return [...last].length === 1 && CJK.test(last);
  }).length;

const participants = (content: Content): number => content.parts.filter((part) => part.ast.startsWith("p:")).length;

/** Tries other wrapping widths, then siblings below each other, until the drawing fits a phone. */
async function drawNarrow(source: string, content: Content): Promise<Drawing> {
  let best = await draw(source, content, NARROW, narrowFlow(170));
  if (best.kind === "timeline") return draw(source.replace(/^(\s*timeline)[ \t]*$/m, "$1 TD"), content, NARROW, NARROW_CONFIG);
  if (best.kind === "sequence") {
    // The columns share the phone's width, but stay wide enough for a word.
    const actors = participants(content);
    const actorMargin = actors > 3 ? 10 : 18;
    const width = Math.min(150, Math.max(76, Math.floor((NARROW_LIMIT - 24) / Math.max(actors, 1)) - actorMargin));
    return draw(source, content, NARROW, { sequence: { ...NARROW_CONFIG.sequence, width, actorMargin } });
  }
  if (best.kind !== "flowchart") return best;
  const fits = (drawing: Drawing): boolean => sizeOf(drawing.svg)[0] <= NARROW_LIMIT;
  const better = (next: Drawing): boolean =>
    fits(best) ? fits(next) && widows(next.svg) < widows(best.svg) : sizeOf(next.svg)[0] < sizeOf(best.svg)[0];
  for (const wrap of [190, 150, 130, 100]) {
    if (fits(best) && widows(best.svg) === 0) return best;
    // Longer lines only help a drawing that has room for them.
    if (wrap > 170 && !fits(best)) continue;
    const next = await draw(source, content, NARROW, narrowFlow(wrap));
    if (better(next)) best = next;
  }
  const sideways = source.replace(/^(\s*(?:flowchart|graph)\s+)(?:TB|TD)\b/m, "$1LR");
  if (fits(best) || sideways === source) return best;
  const next = await draw(sideways, content, undefined, narrowFlow(100));
  return better(next) ? next : best;
}

/** Keeps the author's direction where a desktop column has room for it, and folds what would scroll there. */
async function drawWide(source: string, content: Content): Promise<Drawing> {
  const fits = (drawing: Drawing): boolean => sizeOf(drawing.svg)[0] * 0.78 <= WIDE;
  const roomy: InitializeConfig = participants(content) > 3 ? {} : { sequence: { actorMargin: 70 } };
  const natural = await draw(source, content, undefined, roomy);
  if (fits(natural)) {
    if (natural.kind !== "flowchart" || widows(natural.svg) === 0) return natural;
    const longer = await draw(source, content, undefined, { flowchart: { ...CONFIG.flowchart, wrappingWidth: 215 } });
    return fits(longer) && widows(longer.svg) < widows(natural.svg) ? longer : natural;
  }
  if (natural.kind === "flowchart") {
    const closer = await draw(source, content, undefined, { flowchart: { ...CONFIG.flowchart, nodeSpacing: 24, rankSpacing: 28, wrappingWidth: 150 } });
    if (fits(closer)) return closer;
  }
  const wide = await draw(source, content, WIDE, {});
  if (fits(wide)) return wide;
  const folded = await draw(source, content, 480, narrowFlow(150));
  return sizeOf(folded.svg)[0] < sizeOf(wide.svg)[0] ? folded : wide;
}

/** Sizes the root in CSS: natural size, shrinking to 78 %, then scrolling. The ratio is reserved. */
function place(drawing: Drawing, variant: "dg-any" | "dg-narrow" | "dg-wide"): string {
  const [width, height] = sizeOf(drawing.svg);
  // The text beside it says the same in reading order, so the drawing itself is hidden from readers.
  // Rename CSS variables only in paint attributes. Labels and target keys are literal.
  const themed = drawing.svg.replace(/ (?:style|fill|stroke|font-family|font-size|stroke-width|filter)="[^"]*"/g,
    (value) => value.replace(/--(dg-|mermaid-|_)/g, "--doc-$1"));
  return themed.replace(/^<svg [^>]*>/, (root) =>
    root.replace(/ (?:id|role|aria-[\w-]+|data-mermaid-version)="[^"]*"/g, "")
      .replace(/ width="100%"/, ` width="${Math.ceil(width)}" height="${Math.ceil(height)}" aria-hidden="true"`)
      .replace(/ style="max-width:[^;"]*;?/, ` style="--doc-dg-w:${Math.ceil(width)}px;`)
      .replace(/ class="[^"]*"/, ` class="dg-svg ${variant}"`));
}

const failure = (code: string, cause: unknown): Problem => {
  const message = cause instanceof Error ? cause.message : String(cause);
  const { line, column } = cause instanceof MermaidError ? cause : { line: 1, column: 1 };
  return { level: "error", line, column, code, message };
};

/** What the source says. Needs no drawing. */
export async function describeDiagram(source: string): Promise<Description> {
  try {
    const content = await readSource(createMermaid(), source);
    return { text: content.statements.join("; "), targets: content.parts.map(({ key, label }) => ({ key, label })), problems: [] };
  } catch (cause) {
    return { text: source, targets: [], problems: [failure("DIAGRAM_NOT_READ", cause)] };
  }
}

/** Draws for a phone and a desktop column. A drawing that differs from its source is never returned. */
export async function prepareDiagram(source: string): Promise<PreparedDiagram> {
  try {
    const content = await readSource(createMermaid(), source);
    const [narrow, wide] = [await drawNarrow(source, content), await drawWide(source, content)];
    const problems = [...wide.problems, ...narrow.problems.filter((problem) => !wide.problems.some((other) => other.message === problem.message))];
    if (problems.some((problem) => problem.level === "error")) return { data: null, resources: [], problems };
    const same = Math.abs(sizeOf(narrow.svg)[0] - sizeOf(wide.svg)[0]) < 24;
    return {
      resources: [],
      data: {
        diagram: wide.kind,
        source,
        text: content.statements.join("; "),
        ...(same ? {} : { narrow: place(narrow, "dg-narrow") }),
        wide: place(wide, same ? "dg-any" : "dg-wide"),
      },
      problems,
    };
  } catch (cause) {
    return { data: null, resources: [], problems: [failure("DIAGRAM_NOT_DRAWN", cause)] };
  }
}
