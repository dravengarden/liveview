import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import type { ComponentDefinition, Node } from "../../contract/component.domain.ts";
import { element } from "../../core/html.ts";
import type { DiagramData } from "./diagram.domain.ts";

export const labels = {
  en: {
    kinds: { flowchart: "Flowchart", sequence: "Sequence diagram", state: "State diagram", class: "Class diagram", er: "Entity relationship diagram", timeline: "Timeline" },
    source: "Source",
    viewer: { open: "Open diagram", close: "Close", zoomIn: "Zoom in", zoomOut: "Zoom out", fit: "Fit", rotate: "Rotate", copy: "Copy source", copied: "Copied", notCopied: "Could not copy" },
  },
  zh: {
    kinds: { flowchart: "流程图", sequence: "时序图", state: "状态图", class: "类图", er: "实体关系图", timeline: "时间线" },
    source: "源码",
    viewer: { open: "打开图表", close: "关闭", zoomIn: "放大", zoomOut: "缩小", fit: "适应屏幕", rotate: "旋转", copy: "复制源码", copied: "已复制", notCopied: "无法复制" },
  },
};

type Words = typeof labels.en;

// Only the pinned engine's checked SVG comes here. Keep the tree structural so
// the same view works with the HTML writer and hosts that consume hast directly.
const shapes = new Set(["svg", "g", "rect", "line", "path", "circle", "ellipse", "polygon", "polyline", "text", "tspan", "title", "desc", "defs"]);
// Only fixed publisher rules can enter a style element. Zero specificity keeps
// the drawing responsive to the host without depending on a page stylesheet.
const paint = {
  "dg-box": { fill: "var(--doc-_mb)", stroke: "var(--doc-_nb)", "stroke-width": "var(--doc-_sw)", filter: "var(--doc-_ds)" },
  "dg-tip": { fill: "none", stroke: "var(--doc-_ah)", "stroke-linejoin": "round" },
} as const;
const rules = Object.entries(paint).map(([key, attrs]) => ({
  key,
  entries: Object.entries(attrs),
  css: ":where(.dg-svg ." + key + "){" + Object.entries(attrs).map(([name, value]) => name + ":" + value).join(";") + "}",
}));
function shape(node: DefaultTreeAdapterTypes.ChildNode, used: Set<string>): Node {
  if ("value" in node) return { type: "text", value: node.value };
  if (!("tagName" in node) || !shapes.has(node.tagName)) throw new Error("Unexpected diagram element");
  const attrs: Record<string, string> = {};
  for (const { name, value, prefix } of node.attrs) {
    if (/^(?:on|id$|href$|src$)/i.test(name) || /(?:url\s*\(|@import)/i.test(value)) throw new Error("Unexpected diagram attribute");
    if (name === "data-id") continue;
    attrs[prefix ? `${prefix}:${name}` : name] = value;
  }
  const rule = node.tagName === "rect" ? rules[0] : node.tagName === "path" ? rules[1] : undefined;
  if (rule && rule.entries.every(([name, value]) => attrs[name] === value)) {
    used.add(rule.css);
    for (const [name] of rule.entries) delete attrs[name];
    attrs["class"] = attrs["class"] ? attrs["class"] + " " + rule.key : rule.key;
  }
  const children = node.childNodes.map(child => shape(child, used));
  if (node.tagName === "svg" && used.size) children.unshift(element("style", { "data-chrome": "" }, [...used].join("")));
  return element(node.tagName, attrs, children);
}

export const view: ComponentDefinition["view"] = ({ root, data, labels }) => {
  // SAFETY: the renderer passes this definition's prepared result and one of its label tables.
  const drawn = data as DiagramData | null;
  if (!drawn) throw new Error("Missing prepared diagram");
  // SAFETY: both language tables have this shape.
  const words = labels as Words;
  const controls = Object.fromEntries(Object.entries(words.viewer).map(([key, value]) => [`data-${key.toLowerCase()}`, value]));
  const drawings = parseFragment((drawn.narrow ?? "") + drawn.wide).childNodes.map(node => shape(node, new Set()));
  return element("figure", { ...root, class: ["dg", root["class"]].filter(Boolean).join(" "), "data-component": "diagram@1", ...controls },
    element("div", { class: "dg-stage", tabindex: 0, role: "group", "aria-label": words.kinds[drawn.diagram] }, drawings),
    element("p", { class: "dg-alt" }, drawn.text),
    element("div", { class: "dg-foot", "data-chrome": "" },
      element("details", { class: "dg-source" },
        element("summary", {}, words.source),
        element("pre", { class: "dg-code", tabindex: 0 }, element("code", { class: "language-mermaid" }, drawn.source)))));
};
