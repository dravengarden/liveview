// One state scope: named controls, datasets and values. It runs on the
// expression language and reactive kernel of Interactive View version 1.

import { isUnavailable, parseExpr, type Ast, type EvalDataset } from "../expression/expr.domain.ts";
import { interpolate } from "../expression/interpolate.domain.ts";
import {
  applyAction, buildSpec, computeValues, type InteractiveState, initialState, type Kernel, kernelOf, type Spec,
} from "../expression/kernel.domain.ts";
import type { ColumnType, DataSet, Signal } from "../expression/types.domain.ts";
import type { ControlSpec, DataSpec, StateSpec } from "./contract.domain.ts";

export interface Scope {
  readonly controls: Readonly<Record<string, ControlSpec>>;
  readonly spec: Spec;
}

const typeOf = (v: unknown): ColumnType => typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : "string";

function rowsOf(d: DataSpec): Record<string, unknown>[] | undefined {
  if (d.rows) return d.rows.map((r) => ({ ...r }));
  if (!d.range) return undefined;
  const { name, from, to, step = 1 } = d.range;
  const count = Math.min(500, Math.floor((to - from) / step + 1e-9) + 1);
  return Array.from({ length: Math.max(0, count) }, (_, i) => ({ [name]: from + i * step }));
}

/** The derived expression of a dataset, reading `base`. */
function derived(d: DataSpec, base: string): string | undefined {
  let out = base;
  if (d.where) out = `filter(${out}, ${d.where})`;
  const add = Object.entries(d.add ?? {});
  if (add.length > 0) out = `with(${out}, ${add.map(([k, e]) => `'${k}', ${e}`).join(", ")})`;
  return out === base && !d.of ? undefined : out;
}

export function openScope(state: StateSpec): Scope {
  const data: Record<string, DataSet> = Object.create(null);
  for (const [name, d] of Object.entries(state.data ?? {})) {
    const rows = rowsOf(d);
    const raw = derived(d, rows ? `${name}__rows` : d.of ?? "");
    if (rows) {
      const columns = Object.fromEntries(Object.entries(rows[0] ?? {}).map(([k, v]) => [k, typeOf(v)]));
      data[raw ? `${name}__rows` : name] = { columns, values: rows };
    }
    if (raw) data[name] = { derived: raw };
  }
  const signals: Record<string, Signal> = Object.create(null);
  for (const [name, c] of Object.entries(state.controls ?? {})) {
    signals[name] = { type: c.kind === "slider" ? "number" : c.kind === "toggle" ? "boolean" : "string", init: c.start };
  }
  for (const [name, e] of Object.entries(state.values ?? {})) signals[name] = { type: "number", derived: e };
  return { controls: state.controls ?? {}, spec: buildSpec({ interactiveView: 1, data, signals }) };
}

export type ScopeState = InteractiveState;
export const startOf = (scope: Scope): ScopeState => initialState(scope.spec);

export type Act = { readonly type: "set"; readonly name: string; readonly value: unknown } | { readonly type: "reset" };

export function reduce(scope: Scope, state: ScopeState, act: Act): ScopeState {
  if (act.type === "set") return applyAction(scope.spec, state, { type: "set", signal: act.name, value: act.value });
  return applyAction(scope.spec, state, { type: "reset", signals: Object.keys(scope.controls) });
}

export interface ControlModel {
  readonly name: string;
  readonly spec: ControlSpec;
  readonly value: unknown;
}

/** Everything the Views of a scope may read, for one state of it. */
export interface Reading {
  readonly controls: readonly ControlModel[];
  readonly dirty: boolean;
  number(name: string): number | undefined;
  rows(name: string): EvalDataset["rows"];
  text(template: string): string;
}

export function read(scope: Scope, state: ScopeState): Reading {
  const kernel: Kernel = kernelOf(scope.spec, state.base, computeValues(scope.spec, state.base));
  return {
    controls: Object.entries(scope.controls).map(([name, spec]) => ({ name, spec, value: kernel.get(name) })),
    dirty: kernel.dirty(Object.keys(scope.controls)),
    number: (name) => {
      const v = kernel.get(name);
      return typeof v === "number" && Math.abs(v) <= 1e15 && !isUnavailable(v) ? v : undefined;
    },
    rows: (name) => kernel.data(name)?.rows ?? null,
    text: (template) => {
      const text = interpolate(template, kernel);
      return Math.abs(Number(text)) > 1e15 || text === "NaN" ? "—" : text;
    },
  };
}

export const NO_READING: Reading = { controls: [], dirty: false, number: () => undefined, rows: () => null, text: (t) => t };

// ── what the checker needs to know about names ──────────────────────────────

export interface Names {
  readonly controls: ReadonlySet<string>;
  readonly numbers: ReadonlySet<string>;
  readonly values: ReadonlySet<string>;
  readonly columns: ReadonlyMap<string, readonly string[]>;
}

export function namesOf(state: StateSpec): Names {
  const columns = new Map<string, readonly string[]>();
  const pending = Object.entries(state.data ?? {});
  for (let pass = 0; pass <= pending.length; pass++) {
    for (const [name, d] of pending) {
      const base = d.rows ? Object.keys(d.rows[0] ?? {}) : d.range ? [d.range.name] : columns.get(d.of ?? "");
      if (base) columns.set(name, [...new Set([...base, ...Object.keys(d.add ?? {})])]);
    }
  }
  const controls = Object.entries(state.controls ?? {});
  const values = Object.keys(state.values ?? {});
  return {
    controls: new Set(controls.map(([n]) => n)),
    numbers: new Set([...controls.filter(([, c]) => c.kind === "slider").map(([n]) => n), ...values]),
    values: new Set([...controls.map(([n]) => n), ...values]),
    columns,
  };
}

export interface Reads {
  /** Bare identifiers; `row` names the dataset whose columns are also in reach. */
  readonly names: readonly { readonly name: string; readonly row?: string }[];
  readonly fields: readonly (readonly [dataset: string, column: string])[];
}

/** What an expression reads. Inside `filter(rows, …)` and `with(rows, …)` the
 *  columns of `rows` are names too. Null when it does not parse. */
export function reads(source: string): Reads | null {
  const ast = parseExpr(source);
  if (ast === null) return null;
  const names: { name: string; row?: string }[] = [];
  const fields: [string, string][] = [];
  const base = (a: Ast | undefined): string | undefined =>
    a?.kind === "ident" ? a.name : a?.kind === "call" && a.name === "filter" ? base(a.args[0]) : undefined;
  const walk = (a: Ast, row?: string): void => {
    switch (a.kind) {
      case "ident": names.push({ name: a.name, ...(row === undefined ? {} : { row }) }); break;
      case "unary": walk(a.expr, row); break;
      case "bin": walk(a.left, row); walk(a.right, row); break;
      case "index": walk(a.base, row); walk(a.index, row); break;
      case "call": {
        const rows = a.name === "filter" || a.name === "with";
        a.args.forEach((arg, i) => walk(arg, rows && i > 0 ? base(a.args[0]) ?? row : row));
        break;
      }
      case "field": {
        const of = base(a.base);
        if (of !== undefined) fields.push([of, a.name]);
        if (a.base.kind !== "ident") walk(a.base, row);
        break;
      }
      default:
    }
  };
  walk(ast);
  return { names, fields };
}
