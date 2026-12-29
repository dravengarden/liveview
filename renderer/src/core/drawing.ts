// A static SVG, written again from an allowed list: nothing of the original gets
// into the page unless a rule here names it.

import type { DefaultTreeAdapterTypes } from "parse5";
import { element } from "./html.ts";
import type { Place, Report } from "./problem.domain.ts";
import type { Child, Element as Shape } from "./tree.domain.ts";

type Element = DefaultTreeAdapterTypes.Element;
type Node = DefaultTreeAdapterTypes.ChildNode;

const SVG = "http://www.w3.org/2000/svg";

const ELEMENTS = new Set([
  "svg", "g", "defs", "marker", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan",
  "title", "desc", "linearGradient", "radialGradient", "stop", "clipPath", "pattern",
]);

/** Elements that show the characters inside them. */
const WITH_TEXT = new Set(["text", "tspan", "title", "desc"]);

/** Attributes that CSS can set as well, so a `style` may hold them. */
const LOOK = new Set([
  "clip-path", "clip-rule", "color", "dominant-baseline", "alignment-baseline", "baseline-shift", "fill",
  "fill-opacity", "fill-rule", "font-family", "font-size", "font-style", "font-weight", "letter-spacing", "marker-end",
  "marker-mid", "marker-start", "opacity", "paint-order", "shape-rendering", "stop-color", "stop-opacity", "stroke",
  "stroke-dasharray", "stroke-dashoffset", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-opacity",
  "stroke-width", "text-anchor", "text-decoration", "text-rendering", "vector-effect", "visibility", "word-spacing",
]);

const GEOMETRY = new Set([
  "cx", "cy", "d", "dx", "dy", "fx", "fy", "gradientTransform", "gradientUnits", "height", "lengthAdjust",
  "markerHeight", "markerUnits", "markerWidth", "offset", "orient", "pathLength", "patternContentUnits",
  "patternTransform", "patternUnits", "points", "preserveAspectRatio", "r", "refX", "refY", "rotate", "rx", "ry",
  "spreadMethod", "textLength", "transform", "viewBox", "width", "x", "x1", "x2", "y", "y1", "y2",
  "clipPathUnits",
]);

/** Attributes without an effect here. They go without a word. */
const SILENT = /^(?:class|role|version|lang|baseProfile|data-.*|aria-.*)$/;

/** Everything in a value that has parentheses, apart from a reference. */
const FUNCTIONS = new Set([
  "rgb", "rgba", "hsl", "hsla", "var", "translate", "scale", "rotate", "matrix", "skewx", "skewy",
]);

export interface Drawing {
  readonly label: string | null;
  readonly svg: Shape;
}

/** `prefix` keeps the ids of several drawings on one page apart. */
export function readDrawing(root: Element, prefix: string, placeOf: (node: Node) => Place, report: Report): Drawing {
  const write = (node: Node, inText: boolean): Child => {
    if ("value" in node) return inText ? node.value : [];
    if (!("tagName" in node)) return [];
    const { tagName } = node;
    if (node.namespaceURI !== SVG || !ELEMENTS.has(tagName)) {
      if (tagName === "style") {
        report("html-attribute", placeOf(node), "A drawing may not hold `<style>`.", "Set colours on the shapes.");
      } else if (tagName === "script") {
        report("unsafe-html", placeOf(node), "A drawing may not hold `<script>`.");
      } else {
        report("unknown-element", placeOf(node), `A drawing may not hold \`<${tagName}>\`.`);
      }
      return [];
    }
    const children = tagName === "title" || tagName === "desc"
      ? words(node)
      : node.childNodes.map((child) => write(child, WITH_TEXT.has(tagName)));
    return element(tagName, Object.fromEntries(attributesOf(node)), children);
  };

  const attributesOf = (element: Element): ReadonlyMap<string, string> => {
    const kept = new Map<string, string>();
    const look = new Map<string, string>();
    const refused: string[] = [];
    const place = placeOf(element);
    for (const { name, value, prefix: space } of element.attrs) {
      if (name === "xmlns" || space === "xmlns" || SILENT.test(name)) continue;
      if (/^on/i.test(name)) {
        report("unsafe-html", place, `\`${name}\` would run a script.`);
      } else if (name === "id") {
        if (/^[\w.:-]+$/.test(value)) kept.set("id", prefix + value);
      } else if (name === "style") {
        for (const [property, setting] of declarations(value)) {
          const safe = LOOK.has(property) ? safeValue(setting) : null;
          if (safe !== null) look.set(property, safe);
        }
      } else {
        const safe = !space && (LOOK.has(name) || GEOMETRY.has(name)) ? safeValue(value) : null;
        if (safe === null) refused.push(name);
        else kept.set(name, safe);
      }
    }
    if (refused.length > 0) {
      report("html-attribute", place, `\`<${element.tagName}>\` loses ${list(refused)}.`);
    }
    return new Map([...kept, ...look]);
  };

  const safeValue = (value: string): string | null => {
    const reference = /^\s*url\(\s*["']?#([\w.:-]+)["']?\s*\)\s*$/i.exec(value)?.[1];
    if (reference !== undefined) return `url(#${prefix}${reference})`;
    // A backslash could spell a function that the check below does not see.
    if (value.includes("\\") || value.includes("/*")) return null;
    for (let at = value.indexOf("("); at >= 0; at = value.indexOf("(", at + 1)) {
      // No allowed name is longer than this.
      const name = /[\w-]*$/.exec(value.slice(Math.max(0, at - 20), at).trimEnd())?.[0] ?? "";
      if (!FUNCTIONS.has(name.toLowerCase())) return null;
    }
    return value;
  };

  const attributes = new Map(attributesOf(root));
  // Without a size of its own a drawing would be as wide as the column.
  const [, , width, height] = (attributes.get("viewBox") ?? "").trim().split(/[\s,]+/);
  for (const [name, natural] of [["width", width], ["height", height]] as const) {
    if (isLength(attributes.get(name))) continue;
    if (isLength(natural)) attributes.set(name, natural);
    else attributes.delete(name);
  }
  const title = root.childNodes.find((node): node is Element => "tagName" in node && node.tagName === "title");
  const given = root.attrs.find(({ name }) => name === "aria-label")?.value ?? (title ? words(title) : "");
  const label = given.replace(/\s+/gu, " ").trim() || null;
  if (label === null) {
    report("image-without-alt", placeOf(root), "A drawing has no words for who cannot see it.", "Give it an `aria-label`.");
  }
  const named = { xmlns: SVG, role: "img", "aria-label": label ?? undefined, ...Object.fromEntries(attributes) };
  return { label, svg: element("svg", named, root.childNodes.map((child) => write(child, false))) };
}

const isLength = (value: string | undefined): value is string =>
  value !== undefined && /^(?:\d+\.?\d*|\.\d+)(?:px)?$/.test(value);

/** The `name: value` pairs of a `style` attribute. */
const declarations = (style: string): readonly (readonly [string, string])[] =>
  style.split(";").flatMap((declaration) => {
    const at = declaration.indexOf(":");
    return at < 0 ? [] : [[declaration.slice(0, at).trim().toLowerCase(), declaration.slice(at + 1).trim()] as const];
  });

const words = (element: Element): string =>
  element.childNodes.map((node) => "value" in node ? node.value : "tagName" in node ? words(node) : "").join("");

const list = (names: readonly string[]): string => names.map((name) => `\`${name}\``).join(", ");
