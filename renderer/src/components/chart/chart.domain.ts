import type { Reading } from "../../catalog/scope.domain.ts";
import type { Json } from "../../contract/component.domain.ts";

interface Axis { readonly column: string; readonly label: string }
export interface Chart {
  readonly title: string;
  readonly type: "line" | "area" | "bar";
  readonly data?: string;
  readonly x?: Axis;
  readonly y?: readonly Axis[];
  readonly marker?: string;
  readonly table?: readonly (readonly string[])[];
  readonly bound?: Readonly<Record<string, unknown>>;
}

export function input(props: Json): Chart {
  // SAFETY: catalog validation supplies the table or the named columns.
  return props as unknown as Chart;
}

function number(value: unknown): number | undefined {
  const n = typeof value === "string" && value.trim() ? Number(value.replace(/[,%$¥]/g, "")) : value;
  return typeof n === "number" && Math.abs(n) <= 1e15 ? n : undefined;
}
const short = (n: number) => String(+n.toPrecision(4));
const coord = (n: number) => +n.toFixed(2);

/** A normalized plot. Text stays outside this coordinate transform. */
export function plot(p: Chart, reading?: Reading) {
  const columns = p.table?.[0] ?? [p.x?.label ?? "", ...(p.y ?? []).map(y => y.label)];
  const dataset = p.data ? reading ? reading.rows(p.data) : p.bound?.[p.data] : null;
  const rows: readonly (readonly unknown[])[] = p.table?.slice(1, 501) ?? (Array.isArray(dataset) ?
    dataset.map(row => [p.x, ...(p.y ?? [])].map(axis => axis && row[axis.column])) : []);
  const bars = p.type === "bar";
  const names = columns.slice(1);
  const ys = rows.map(row => names.map((_, i) => number(row[i + 1])));
  const xs = rows.map(row => number(row[0]));
  const numeric = !bars && xs.length > 1 && xs.every(x => x !== undefined);
  const values = ys.flat().filter(v => v !== undefined);
  const empty = rows.some(row => row[0] == null || (typeof row[0] === "number" && number(row[0]) === undefined)) || !values.length || values.length !== rows.length * names.length;
  const table = empty ? [] : rows.map(row => row.map(v => String(v)));
  const min = numeric ? Math.min(...xs) : 0;
  const max = numeric ? Math.max(...xs) : Math.max(1, rows.length - 1);
  const across = (v: number) => coord(100 * (v - min) / (max - min || 1));
  const x = (i: number) => bars ? coord(100 * (i + .5) / rows.length) : numeric ? across(xs[i]!) : rows.length === 1 ? 50 : across(i);
  const mark = p.marker ? number(reading ? reading.number(p.marker) : p.bound?.[p.marker]) : undefined;
  const threshold = bars ? mark ?? 0 : 0;
  const lo = empty ? 0 : Math.min(0, threshold, ...values);
  const hi = empty ? 1 : Math.max(0, threshold, ...values) || (lo === 0 ? 1 : 0);
  const y = (v: number) => coord(100 * (hi - v) / (hi - lo || 1));
  const baseline = coord(100 - y(0));
  const zero = bars ? "M" + baseline + " 0V100" : "M0 " + y(0) + "H100";
  const marker = mark === undefined || empty ? -1 : bars ? coord(100 - y(mark)) :
    numeric && mark >= min && mark <= max ? across(mark) : -1;
  let nearest = 0;
  if (!bars && marker >= 0) for (let i = 1; i < xs.length; i++) {
    if (Math.abs(x(i) - marker) < Math.abs(x(nearest) - marker)) nearest = i;
  }
  const series = names.map((label, j) => {
    let path = "";
    const w = 76 / (rows.length || 1) / names.length;
    if (!empty) ys.forEach((row, i) => {
      const top = y(row[j]!);
      const offset = coord(x(i) + (j - names.length / 2) * w);
      path += bars ? "M" + baseline + " " + offset + "H" + coord(100 - top) + "v" + coord(w * .91) + "H" + baseline + "Z"
        : (i ? "L" : "M") + x(i) + " " + top;
    });
    if (path && !bars && rows.length === 1) path += "h.01";
    const shade = !empty && p.type === "area" ? path + "L" + x(rows.length - 1) + " " + y(0) + "L" + x(0) + " " + y(0) + "Z" : "";
    const value = !empty && !bars && marker >= 0 ? short(ys[nearest]![j]!) : "";
    return { label, path, shade, value };
  });
  const ticks = bars ? [lo, (hi + lo) / 2, hi].map((v, i) => ({ at: 50 * i, text: short(v) })) : [0, Math.floor(rows.length / 2), rows.length - 1].map((i, j) => {
    const label = numeric ? short(xs[i]!) : String(rows[i]?.[0] ?? "");
    return { at: i >= 0 && rows.length ? x(i) : 0,
      text: (j === 1 && rows.length < 3) || (j === 2 && rows.length < 2) ? "" : label.length > 9 ? label.slice(0, 8) + "…" : label };
  });
  const height = bars ? Math.max(164, table.length * 28) : 164;
  const levels = bars ? table.map((row, i) => {
    const label = row[0] ?? "";
    return { at: height * (i + .5) / table.length, text: label.length > 7 ? label.slice(0, 6) + "…" : label };
  }) : [hi, (hi + lo) / 2, lo].map((v, i) => ({ at: 82 * i, text: short(v) }));
  const summary = empty ? "" : columns.map((column, i) =>
    column + " " + table[0]![i] + " → " + table.at(-1)![i]).join(", ");
  return { empty, summary, scale: lo + ":" + hi, columns: [...columns], table, series, ticks, marker, zero, height, levels };
}

export type Plot = ReturnType<typeof plot>;
