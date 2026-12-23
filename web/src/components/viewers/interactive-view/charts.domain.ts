// Everything a chart shows, computed from its dataset and the current signals:
// plot data, axis domains, series emphasis, category dimming and overlays. The
// View adds only theme colours and geometry. Unavailable or empty data resolves
// to an `empty` plot, never a throw.

import { isUnavailable } from "./expr.domain.ts";
import type { Kernel, Selection, SignalReader } from "./kernel.domain.ts";
import { cellNumber, clampBins, numericExtent } from "./numeric.domain.ts";
import type { ChartField, GroupChart, Overlay, Signal } from "./types.domain.ts";

type Row = Record<string, unknown>;
export type AxisDomain = readonly [number, number] | readonly ["auto", "auto"];

export interface Series {
  readonly column: string;
  readonly label: string;
  /** Emphasis from the `highlight` control; a legend selection overrides it. */
  readonly opacity: number;
}

/** A reference line (`at`) or band (`from`–`to`) across one axis. */
export type PlotOverlay =
  | { readonly id: string; readonly shape: "line"; readonly axis: "x" | "y"; readonly at: number | string; readonly label: string }
  | {
    readonly id: string;
    readonly shape: "band";
    readonly axis: "x" | "y";
    readonly from: number | string;
    readonly to: number | string;
    readonly label: string;
  };

interface PlotBase {
  /** Identifies the plot's box for remeasuring. */
  readonly id: string;
  readonly title: string;
  /** Clicking a datum writes this selection's column into its signal. */
  readonly selection: Selection | null;
  /** A `highlight` control currently emphasises one series. */
  readonly highlighted: boolean;
  readonly overlays: readonly PlotOverlay[];
}

interface XAxisOf {
  readonly xColumn: string;
  readonly xType: "number" | "category";
}

export interface Candle {
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly opacity: number;
}

export type Plot =
  | { readonly kind: "empty"; readonly message: string }
  | (PlotBase & XAxisOf & {
    readonly kind: "line";
    readonly rows: Row[];
    readonly series: readonly Series[];
    readonly curved: boolean;
    readonly yDomain: AxisDomain;
  })
  | (PlotBase & XAxisOf & {
    readonly kind: "area";
    readonly rows: Row[];
    readonly series: readonly Series[];
    readonly stacked: boolean;
  })
  | (PlotBase & {
    readonly kind: "bar";
    readonly xColumn: string;
    readonly rows: Row[];
    readonly series: readonly Series[];
    readonly stacked: boolean;
    /** Per-row opacity while a category is picked, else null. */
    readonly categoryOpacity: readonly number[] | null;
  })
  | (PlotBase & {
    readonly kind: "barHorizontal";
    readonly rows: Row[];
    readonly categoryColumn: string;
    readonly value: { readonly column: string; readonly label: string };
    readonly categoryOpacity: readonly number[];
  })
  | (PlotBase & {
    readonly kind: "pie";
    readonly slices: { name: string; value: number; row: Row }[];
    readonly donut: boolean;
    readonly categoryOpacity: readonly number[];
  })
  | (PlotBase & {
    readonly kind: "scatter";
    readonly x: { readonly column: string; readonly label: string; readonly domain: AxisDomain };
    readonly y: { readonly column: string; readonly label: string; readonly domain: AxisDomain };
    readonly size: { readonly column: string; readonly label: string } | null;
    readonly groups: readonly { readonly name: string; readonly rows: Row[]; readonly opacity: number }[];
  })
  | (PlotBase & {
    readonly kind: "histogram";
    readonly label: string;
    readonly buckets: { bin: string; count: number }[];
  })
  | (PlotBase & XAxisOf & {
    readonly kind: "candlestick";
    /** The dataset rows plus `_hl` ([low, high]) and `_candle`. */
    readonly rows: Row[];
    readonly averages: readonly Series[];
    readonly yDomain: readonly [number, number];
  })
  | (PlotBase & XAxisOf & {
    readonly kind: "volume";
    readonly rows: Row[];
    readonly value: { readonly column: string; readonly label: string };
    /** Up/down per row when open and close are given, else null. */
    readonly rising: readonly boolean[] | null;
  })
  | (PlotBase & {
    readonly kind: "depth";
    /** The dataset rows plus the cumulated `_bid` and `_ask`. */
    readonly rows: Row[];
    readonly price: { readonly column: string; readonly label: string };
  });

const DIMMED_SERIES = 0.16;
const DIMMED_CATEGORY = 0.28;

function named(f: ChartField): { column: string; label: string } {
  return { column: f.column, label: f.label ?? f.column };
}

function numColumn(rows: readonly Row[], col: string): number[] {
  const out: number[] = [];
  for (const r of rows) {
    const v = cellNumber(r[col]);
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

// A data-fit numeric domain (with headroom) for a value axis. recharts' default
// y-domain is `[0, 'auto']`, which forces zero into view — so a tightly-clustered
// high-value series (e.g. prices around 100) collapses into a flat ribbon at the
// top of the plot and its structure (crossings, swings) becomes invisible. We
// instead fit the axis to the data extent ±8% headroom. Because the returned
// domain already contains all data and recharts keeps `allowDataOverflow` off,
// a reactive overlay (a threshold line/band with `ifOverflow="extendDomain"`)
// still pushes the axis outward to stay visible. Used for line & scatter (bar
// keeps a zero baseline — a bar's length must be read from zero).
export function fitDomain(values: readonly number[]): AxisDomain {
  const extent = numericExtent(values);
  if (extent === null) return ["auto", "auto"];
  const [lo, hi] = extent;
  if (lo === hi) {
    const p = Math.abs(lo) * 0.05 || 1;
    return [lo - p, hi + p];
  }
  const pad = (hi - lo) * 0.08;
  return [lo - pad, hi + pad];
}

/** Read an overlay signal accessor (`name` or `name[0]`) to a raw axis value
 *  (number or temporal string), or null when unavailable — so a not-yet-set or
 *  UNAVAILABLE signal simply hides the overlay rather than drawing garbage. */
function readAxis(kernel: SignalReader, acc: string): number | string | null {
  const m = /^([A-Za-z_]\w*)(?:\[(\d+)\])?$/.exec(acc.trim());
  if (!m) return null;
  let v: unknown = kernel.get(m[1] ?? "");
  if (m[2] !== undefined) v = Array.isArray(v) ? v[Number(m[2])] : undefined;
  if (v == null || isUnavailable(v)) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") return v;
  return null;
}

/** A null (unavailable) signal simply omits its overlay. */
function resolveOverlays(overlays: readonly Overlay[] | undefined, kernel: SignalReader): PlotOverlay[] {
  const out: PlotOverlay[] = [];
  (overlays ?? []).forEach((ov, i) => {
    const id = `o${i}`;
    const label = ov.label ?? "";
    if (ov.overlay === "hLine" || ov.overlay === "vLine") {
      const at = readAxis(kernel, ov.value);
      if (at !== null) out.push({ id, shape: "line", axis: ov.overlay === "hLine" ? "y" : "x", at, label });
    } else {
      const from = readAxis(kernel, ov.from);
      const to = readAxis(kernel, ov.to);
      if (from !== null && to !== null) {
        out.push({ id, shape: "band", axis: ov.overlay === "hBand" ? "y" : "x", from, to, label });
      }
    }
  });
  return out;
}

function fmtEdge(n: number): string {
  return Math.abs(n) >= 1000 || Number.isInteger(n) ? String(Math.round(n)) : n.toFixed(2);
}

export function histogram(
  values: readonly number[],
  requestedBins: number | undefined,
): { bin: string; count: number }[] {
  const extent = numericExtent(values);
  if (extent === null) return [];
  const [min, max] = extent;
  const bins = clampBins(requestedBins);
  if (min === max) return [{ bin: fmtEdge(min), count: values.length }];
  const width = (max - min) / bins;
  const buckets = Array.from({ length: bins }, () => 0);
  for (const v of values) {
    let idx = Math.floor((v - min) / width);
    if (idx >= bins) idx = bins - 1; // the maximum falls in the last bucket
    if (idx < 0) idx = 0;
    buckets[idx] = (buckets[idx] ?? 0) + 1;
  }
  return buckets.map((count, i) => ({
    bin: `${fmtEdge(min + i * width)}–${fmtEdge(min + (i + 1) * width)}`,
    count,
  }));
}

/** Cumulate order-book sizes outward from the mid: asks sum up from the lowest
 *  price, bids sum down from the highest — the classic depth "valley". */
export function depthData(rows: readonly Row[], priceCol: string, bidCol: string, askCol: string): Row[] {
  // A non-numeric price sorts last (a NaN comparator result would make the
  // sort order engine-defined).
  const price = (r: Row): number => {
    const p = cellNumber(r[priceCol]);
    return Number.isFinite(p) ? p : Infinity;
  };
  const sorted = [...rows].sort((a, b) => {
    const pa = price(a);
    const pb = price(b);
    return pa < pb ? -1 : pa > pb ? 1 : 0;
  });
  let ask = 0;
  const out = sorted.map((r): Row => {
    ask += Math.max(0, cellNumber(r[askCol]) || 0);
    return { ...r, _ask: ask };
  });
  let bid = 0;
  for (const row of out.toReversed()) {
    bid += Math.max(0, cellNumber(row[bidCol]) || 0);
    row["_bid"] = bid;
  }
  return out;
}

function groupBy(rows: readonly Row[], col: string): { name: string; rows: Row[] }[] {
  const map = new Map<string, Row[]>();
  for (const r of rows) {
    const key = String(r[col]);
    const group = map.get(key);
    if (group) group.push(r);
    else map.set(key, [r]);
  }
  return [...map.entries()].map(([name, grouped]) => ({ name, rows: grouped }));
}

const nonEmptyText = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** Series emphasis from the optional `highlight` signal (fed by a docked
 *  segmented/select control), so the control visibly COMMANDS the plot. A series
 *  matches by its column OR its display label.
 *
 *  Only series that are IN the highlight control's option set (e.g. the three
 *  MAs a segmented control offers) are dimmed — any other series (a price line
 *  the reader compares against) stays bold as the anchor. A plain string
 *  highlight has no options, so it isolates the picked series. */
function seriesEmphasis(
  spec: GroupChart,
  kernel: SignalReader,
  signals: Record<string, Signal>,
): { highlighted: boolean; opacity: (column: string, label: string) => number } {
  const highlight = spec.highlight ? nonEmptyText(kernel.get(spec.highlight)) : null;
  const widget = spec.highlight ? signals[spec.highlight]?.widget : undefined;
  const options = widget && "options" in widget ? widget.options.map((o) => String(o.value)) : [];
  return {
    highlighted: highlight !== null,
    opacity: (column, label) => {
      if (highlight === null || column === highlight || label === highlight) return 1;
      const pickable = options.length === 0 || options.includes(column) || options.includes(label);
      return pickable ? DIMMED_SERIES : 1;
    },
  };
}

/** Resolve one chart against the current signals. */
export function resolvePlot(
  id: string,
  spec: GroupChart,
  kernel: Kernel,
  signals: Record<string, Signal>,
): Plot {
  const title = spec.title ?? "";
  const ds = kernel.data(spec.data);
  const rows = ds?.rows ?? null;
  // Click-to-select binding (from a `from` signal): clicking a categorical datum
  // writes `datum[column]` into the bound signal, cross-filtering other charts.
  // The current value also highlights the picked category here.
  const selection = spec.id ? kernel.selection(spec.id) : null;
  if (!ds || !rows || rows.length === 0) {
    const none = "no data available";
    return { kind: "empty", message: title ? `${title}: ${none}` : none };
  }

  const emphasis = seriesEmphasis(spec, kernel, signals);
  const seriesOf = (f: ChartField): Series => {
    const s = named(f);
    return { ...s, opacity: emphasis.opacity(s.column, s.label) };
  };
  const picked = selection ? kernel.get(selection.signal) : undefined;
  const selected = picked != null && !isUnavailable(picked) && picked !== "" ? picked : null;
  // `spotlight`: a widget-driven signal names the selected x-CATEGORY, so a
  // `select`/`segmented` lights up one candle/bar and dims the rest. A datum
  // stays bold only if it matches BOTH the click selection and the spotlight.
  const spotlight = spec.spotlight ? nonEmptyText(kernel.get(spec.spotlight)) : null;
  const categoryOpacity = (v: unknown): number =>
    (selected === null || String(v) === String(selected)) &&
      (spotlight === null || String(v) === spotlight)
      ? 1
      : DIMMED_CATEGORY;
  const xAxis = (f: ChartField): XAxisOf => {
    const t = ds.columns[f.column];
    return { xColumn: f.column, xType: t === "number" || t === "integer" ? "number" : "category" };
  };
  const base: PlotBase = {
    id,
    title,
    selection,
    highlighted: emphasis.highlighted,
    overlays: resolveOverlays(spec.overlays, kernel),
  };

  const mark = spec.mark;
  switch (mark.chart) {
    case "line":
      return {
        ...base,
        ...xAxis(mark.x),
        kind: "line",
        rows,
        series: mark.y.map(seriesOf),
        curved: mark.curved === true,
        yDomain: fitDomain(mark.y.flatMap((s) => numColumn(rows, s.column))),
      };
    case "area":
      return {
        ...base,
        ...xAxis(mark.x),
        kind: "area",
        rows,
        series: mark.y.map(seriesOf),
        stacked: mark.stacked === true,
      };
    case "bar":
      return {
        ...base,
        kind: "bar",
        xColumn: mark.x.column,
        rows,
        series: mark.y.map(seriesOf),
        stacked: mark.stacked === true,
        categoryOpacity: selection !== null || spotlight !== null
          ? rows.map((r) => categoryOpacity(r[mark.x.column]))
          : null,
      };
    case "barHorizontal":
      return {
        ...base,
        kind: "barHorizontal",
        rows,
        categoryColumn: mark.category.column,
        value: named(mark.value),
        categoryOpacity: rows.map((r) => categoryOpacity(r[mark.category.column])),
      };
    case "pie": {
      const slices = rows
        .map((r) => ({
          name: String(r[mark.category.column]),
          value: cellNumber(r[mark.value.column]),
          row: r,
        }))
        .filter((d) => Number.isFinite(d.value));
      return {
        ...base,
        kind: "pie",
        slices,
        donut: mark.donut === true,
        categoryOpacity: slices.map((d) => categoryOpacity(d.name)),
      };
    }
    case "scatter": {
      const y = named(mark.y);
      const groups = mark.series ? groupBy(rows, mark.series.column) : [{ name: y.label, rows }];
      return {
        ...base,
        kind: "scatter",
        x: { ...named(mark.x), domain: fitDomain(numColumn(rows, mark.x.column)) },
        y: { ...y, domain: fitDomain(numColumn(rows, mark.y.column)) },
        size: mark.size ? named(mark.size) : null,
        groups: groups.map((g) => ({ ...g, opacity: emphasis.opacity(g.name, g.name) })),
      };
    }
    case "histogram":
      return {
        ...base,
        kind: "histogram",
        label: named(mark.value).label,
        buckets: histogram(numColumn(rows, mark.value.column), mark.bins),
      };
    case "candlestick": {
      const lo = numericExtent(numColumn(rows, mark.low.column))?.[0] ?? 0;
      const hi = numericExtent(numColumn(rows, mark.high.column))?.[1] ?? 1;
      const pad = (hi - lo) * 0.05 || 1;
      return {
        ...base,
        ...xAxis(mark.x),
        kind: "candlestick",
        rows: rows.map((r) => {
          const candle: Candle = {
            open: cellNumber(r[mark.open.column]),
            high: cellNumber(r[mark.high.column]),
            low: cellNumber(r[mark.low.column]),
            close: cellNumber(r[mark.close.column]),
            opacity: categoryOpacity(r[mark.x.column]),
          };
          return { ...r, _hl: [candle.low, candle.high], _candle: candle };
        }),
        averages: (mark.ma ?? []).map(seriesOf),
        yDomain: [lo - pad, hi + pad],
      };
    }
    case "volume": {
      const { open, close } = mark;
      return {
        ...base,
        ...xAxis(mark.x),
        kind: "volume",
        rows,
        value: named(mark.value),
        rising: open && close
          ? rows.map((r) => cellNumber(r[close.column]) >= cellNumber(r[open.column]))
          : null,
      };
    }
    case "depth":
      return {
        ...base,
        kind: "depth",
        rows: depthData(rows, mark.price.column, mark.bid.column, mark.ask.column),
        price: named(mark.price),
      };
    default:
      return assertNever(mark);
  }
}

function assertNever(x: never): never {
  throw new Error(`unhandled chart mark: ${JSON.stringify(x)}`);
}
