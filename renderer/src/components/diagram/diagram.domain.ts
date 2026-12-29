import type { Problem } from "../../contract/component.domain.ts";

export type DiagramKind = "flowchart" | "sequence" | "state" | "class" | "er" | "timeline";

/** Made at publish time; plain data for the view. The drawings hold no id, so any page can take them. */
export type DiagramData = {
  readonly diagram: DiagramKind;
  readonly source: string;
  readonly text: string;
  /** For a phone's column. Absent if `wide` suits both. */
  readonly narrow?: string;
  readonly wide: string;
};

export interface PreparedDiagram {
  readonly data: DiagramData | null;
  readonly resources: readonly [];
  readonly problems: readonly Problem[];
}

export const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ── Colour ────────────────────────────────────────────────────────────────

/** What is kept of an authored colour: its hue, how colourful it is, and its depth (0 pale, 1 dark). */
export interface Tone {
  readonly hue: number;
  readonly chroma: number;
  readonly depth: number;
}

const NAMED: Readonly<Record<string, string>> = {
  white: "#fff", black: "#000", red: "#f00", green: "#008000", blue: "#00f", yellow: "#ff0",
  orange: "#ffa500", purple: "#800080", pink: "#ffc0cb", gray: "#808080", grey: "#808080",
  lightblue: "#add8e6", lightgreen: "#90ee90", lightyellow: "#ffffe0", lightgray: "#d3d3d3",
  lightgrey: "#d3d3d3",
};

function parseRgb(css: string): readonly [number, number, number] | null {
  const value = NAMED[css.trim().toLowerCase()] ?? css.trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])[0-9a-f]?$/i.exec(value);
  // SAFETY: both patterns capture three channels and map preserves their order.
  if (short) return [1, 2, 3].map((i) => parseInt(short[i]! + short[i]!, 16)) as [number, number, number];
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(?:[0-9a-f]{2})?$/i.exec(value);
  if (long) return [1, 2, 3].map((i) => parseInt(long[i]!, 16)) as [number, number, number];
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(value);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/** Null for what is not a plain colour, such as `none`, `transparent` or `var(…)`. */
export function toneOf(css: string): Tone | null {
  const rgb = parseRgb(css);
  if (!rgb) return null;
  // SAFETY: linearising each channel preserves the RGB triple.
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const exact = Math.hypot(x, y);
  // A pale tint has little colour of its own, and on a dark page it would turn grey.
  const chroma = exact < 0.012 ? exact : Math.max(exact, 0.04);
  return {
    hue: exact < 0.004 ? 0 : Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360),
    chroma: Math.round(Math.min(chroma, 0.12) * 1000) / 1000,
    depth: Math.round(Math.min(1, Math.max(0, (0.98 - lightness) / 0.5)) * 100) / 100,
  };
}

/** The custom properties that `theme.css` turns into the fill, border and ink of the theme. */
export const toneStyle = (tone: Tone): string =>
  `--dg-h:${tone.hue};--dg-c:${tone.chroma};--dg-d:${tone.depth}`;
