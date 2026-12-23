// The reactive kernel — Pluto-style signals as pure functions. The model owns
// one immutable `InteractiveState` per mounted document; every action produces
// a new state, and the derived cells and the resolved view are recomputed from
// it. A render therefore only ever reads values from the state it was built
// for, so a widget's write and a tile's read cannot observe different snapshots.
//
// The Rust checker guarantees the signal/derived graph is a DAG, so a bounded
// number of re-evaluation passes converges (no scheduler, no cycle handling).
// We recompute all derived cells to a fixpoint whenever a base signal changes —
// the catalog is small, so this is cheap and always terminates.

import type { Document, Opt } from "./types.domain.ts";
import {
  evalDatasetExpr,
  evalDerived,
  isUnavailable,
  parseExpr,
  UNAVAILABLE,
  type Ast,
  type EvalDataset,
  type EvalEnv,
} from "./expr.domain.ts";
import { clampNumber, parseNumberDraft } from "./numeric.domain.ts";

/** A chart's click-to-select binding: clicking a datum writes `datum[column]`
 *  into `signal`. Computed from every signal whose source is a `from`. */
export interface Selection {
  signal: string;
  column: string;
}

/** Reads one signal; a missing name reads as UNAVAILABLE. */
export interface SignalReader {
  get(name: string): unknown;
}

/** The read surface the resolver uses for one state of the document. */
export interface Kernel extends SignalReader {
  /** True when ANY of `names` currently differs from its declared `init` — so a
   *  card can show a Reset affordance only when there's something to reset. */
  dirty(names: string[]): boolean;
  /** A named dataset's schema + rows (`rows: null` ⇒ unavailable). A `derived`
   *  dataset is recomputed reactively, so a chart reading it cross-filters live
   *  as its input signals change. */
  data(name: string): EvalDataset | null;
  /** The click-to-select binding for a chart `id`, or null if none selects it. */
  selection(chartId: string): Selection | null;
}

/** The base signal values: everything that is not derived. */
export type BaseSignals = Record<string, unknown>;

/** One mounted document's state. */
export interface InteractiveState {
  readonly base: BaseSignals;
  /** Number-input text that is still being edited, by control id. */
  readonly drafts: Readonly<Record<string, string>>;
  /** Bumped when a plot's box settles at a new width, by plot id. */
  readonly plotVersions: Readonly<Record<string, number>>;
}

/** Everything a reader (or a plot's box) can do to a document. */
export type InteractiveAction =
  | { type: "set"; signal: string; value: unknown }
  | { type: "pick"; signal: string; options: readonly Opt[]; keys: readonly string[]; many: boolean }
  | { type: "pickDatum"; selection: Selection; row: Record<string, unknown> }
  | { type: "reset"; signals: readonly string[] }
  | { type: "typeNumber"; control: string; signal: string; text: string; min?: number; max?: number }
  | { type: "endTyping"; control: string }
  | { type: "plotResized"; plot: string };

interface Cell {
  name: string;
  ast: Ast | null;
}

// The static shape of a document, parsed once per doc: static datasets, the
// derived-dataset + derived-signal ASTs, the initial base-signal values, and the
// chart→selection bindings.
export interface Spec {
  staticData: Record<string, EvalDataset>;
  derivedData: Cell[];
  derivedSignals: Cell[];
  initialBase: BaseSignals;
  selections: Record<string, Selection>;
}

export interface Computed {
  values: Record<string, unknown>;
  datasets: Record<string, EvalDataset>;
}

export function buildSpec(doc: Document): Spec {
  const staticData: Record<string, EvalDataset> = {};
  const derivedData: Cell[] = [];
  const data = doc.data ?? {};
  for (const name of Object.keys(data)) {
    const d = data[name];
    if (!d) continue;
    if (typeof d.derived === "string") {
      derivedData.push({ name, ast: parseExpr(d.derived) });
      continue;
    }
    // Inline `values` load eagerly; a `source`-backed dataset is unavailable
    // here (rows: null) — every dependent becomes unavailable, which is exactly
    // the resilience contract (§9).
    const rows = Array.isArray(d.values) ? (d.values as Record<string, unknown>[]) : null;
    staticData[name] = { columns: d.columns ?? {}, rows };
  }

  const derivedSignals: Cell[] = [];
  const initialBase: Record<string, unknown> = {};
  const selections: Record<string, Selection> = {};
  const signals = doc.signals ?? {};
  for (const name of Object.keys(signals)) {
    const sig = signals[name];
    if (!sig) continue;
    if (typeof sig.derived === "string") {
      derivedSignals.push({ name, ast: parseExpr(sig.derived) });
      continue;
    }
    // A widget/selection signal: seed from `init` (or a type-appropriate empty,
    // so widgets are controlled from the first render). The initial is what a
    // `button` reset snaps back to. A `from` signal also registers its chart
    // binding, so the target chart becomes clickable.
    initialBase[name] = sig.init === undefined ? emptyFor(sig.type) : sig.init;
    if (sig.from) selections[sig.from.chart] = { signal: name, column: sig.from.select };
  }
  return { staticData, derivedData, derivedSignals, initialBase, selections };
}

// Recompute every derived cell (datasets first, then signals) to a fixpoint (≤ N
// passes for N cells, since the checker proved the graph is a DAG). Each pass
// reads a snapshot of the previous pass's values; a cell reading a not-yet-final
// dependency settles on the next pass.
export function computeValues(spec: Spec, base: BaseSignals): Computed {
  const values: Record<string, unknown> = { ...base };
  for (const cell of spec.derivedSignals) values[cell.name] = UNAVAILABLE;
  const datasets: Record<string, EvalDataset> = { ...spec.staticData };
  for (const cell of spec.derivedData) datasets[cell.name] = { columns: {}, rows: null };

  const maxPasses = spec.derivedSignals.length + spec.derivedData.length + 1;
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = false;
    const env: EvalEnv = { signals: { ...values }, datasets: { ...datasets } };
    for (const cell of spec.derivedData) {
      const next = cell.ast === null ? { columns: {}, rows: null } : evalDatasetExpr(cell.ast, env);
      if (!sameDataset(datasets[cell.name], next)) {
        datasets[cell.name] = next;
        changed = true;
      }
    }
    for (const cell of spec.derivedSignals) {
      const next = cell.ast === null ? UNAVAILABLE : evalDerived(cell.ast, env);
      if (!sameScalar(values[cell.name], next)) {
        values[cell.name] = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return { values, datasets };
}

/** The state a freshly mounted document starts from. */
export function initialState(spec: Spec): InteractiveState {
  return { base: spec.initialBase, drafts: {}, plotVersions: {} };
}

/** The read surface for one base state and the cells derived from it. */
export function kernelOf(spec: Spec, base: BaseSignals, computed: Computed): Kernel {
  return {
    get: (name) => (Object.hasOwn(computed.values, name) ? computed.values[name] : UNAVAILABLE),
    data: (name) => computed.datasets[name] ?? null,
    selection: (chartId) => spec.selections[chartId] ?? null,
    dirty: (names) =>
      names.some((n) =>
        Object.hasOwn(spec.initialBase, n) &&
        !valueEqual(base[n], spec.initialBase[n])
      ),
  };
}

// Stable identity for an option's raw JSON value (number/string/boolean), used
// as the DOM select/toggle key while the signal stores the value verbatim.
export function optionKey(v: unknown): string {
  return JSON.stringify(v ?? null);
}

/** The state after `action`. */
export function applyAction(
  spec: Spec,
  state: InteractiveState,
  action: InteractiveAction,
): InteractiveState {
  const set = (signal: string, value: unknown): InteractiveState => ({
    ...state,
    base: { ...state.base, [signal]: value },
  });
  switch (action.type) {
    case "set":
      return set(action.signal, action.value);
    case "pick": {
      const values = action.keys
        .map((k) => action.options.find((o) => optionKey(o.value) === k))
        .filter((o): o is Opt => o !== undefined)
        .map((o) => o.value);
      if (action.many) return set(action.signal, values);
      return values.length === 0 ? state : set(action.signal, values[0]);
    }
    case "pickDatum":
      // Only a column the clicked datum really has is written.
      return Object.hasOwn(action.row, action.selection.column)
        ? set(action.selection.signal, action.row[action.selection.column])
        : state;
    case "reset": {
      const base = { ...state.base };
      for (const n of action.signals) {
        if (Object.hasOwn(spec.initialBase, n)) base[n] = spec.initialBase[n];
      }
      return { ...state, base };
    }
    case "typeNumber": {
      const typed = { ...state, drafts: { ...state.drafts, [action.control]: action.text } };
      const n = parseNumberDraft(action.text);
      return n === null
        ? typed
        : { ...typed, base: { ...state.base, [action.signal]: clampNumber(n, action.min, action.max) } };
    }
    case "endTyping": {
      const { [action.control]: _dropped, ...drafts } = state.drafts;
      return { ...state, drafts };
    }
    case "plotResized":
      return {
        ...state,
        plotVersions: {
          ...state.plotVersions,
          [action.plot]: (state.plotVersions[action.plot] ?? 0) + 1,
        },
      };
  }
}

function sameScalar(a: unknown, b: unknown): boolean {
  if (isUnavailable(a) && isUnavailable(b)) return true;
  return Object.is(a, b);
}

// Structural equality for a "dirty" check: interval/array signals hold arrays, so
// a value dragged back to its init (a fresh array of identical contents) reads as
// clean. Scalars fall back to Object.is.
function valueEqual(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  }
  return Object.is(a, b);
}

// Cheap structural equality for the fixpoint: `filter` reuses the input's row
// object references, so a stable input yields reference-equal rows — comparing
// length + per-row identity converges without deep-equality cost.
function sameDataset(a: EvalDataset | undefined, b: EvalDataset): boolean {
  if (!a) return false;
  if (a.rows === null || b.rows === null) return a.rows === b.rows;
  if (a.rows.length !== b.rows.length) return false;
  for (let i = 0; i < a.rows.length; i++) {
    if (!Object.is(a.rows[i], b.rows[i])) return false;
  }
  return true;
}

// A type-appropriate empty when a signal declares no `init` — keeps widgets
// controlled from the first render (never an uncontrolled→controlled warning).
function emptyFor(type: string): unknown {
  switch (type) {
    case "boolean":
      return false;
    case "number":
    case "integer":
      return 0;
    case "interval<number>":
      return [0, 0];
    case "interval<temporal>":
      return ["", ""];
    case "array<enum>":
      return [];
    default:
      return "";
  }
}
